import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

const MAGIC = 0x184d2204;
const WINDOW = 65535;
const MAX_REGIONS = 8192;
const MAX_EXPANSION = 64 * 1024 * 1024;
const BLOCK_LIMITS: Record<number, number> = {
  4: 64 * 1024,
  5: 256 * 1024,
  6: 1024 * 1024,
  7: 4 * 1024 * 1024,
};

const parts = {
  magic: ['Magic', 'header', 1],
  flg: ['FLG', 'header', 2],
  bd: ['BD', 'header', 3],
  size: ['Content size', 'metadata', 3],
  dict: ['Dictionary ID', 'metadata', 3],
  hc: ['Header checksum', 'header', 6],
  word: ['Block size', 'index', 4],
  raw: ['Uncompressed data', 'payload', 4],
  packed: ['Compressed data', 'payload', 5],
  bc: ['Block checksum', 'metadata', 6],
  end: ['EndMark', 'trailer', 7],
  cc: ['Content checksum', 'trailer', 6],
  skip: ['Skippable frame', 'metadata', 8],
  remainder: ['Remaining bytes', 'trailer', 8],
} as const;

export type Part = keyof typeof parts;
export interface Lz4Region extends ByteRegion {
  part: Part;
  frame: number;
  block?: number;
  verification?: 'verified' | 'mismatch' | 'unverified';
}

export function detectLz4(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[0] === 0x04 && bytes[1] === 0x22 && bytes[2] === 0x4d && bytes[3] === 0x18;
}

export function descriptorBits(part: 'flg' | 'bd', byte: number) {
  function field(high: number, low: number, label: string, display?: string) {
    const value = (byte >>> low) & ((1 << (high - low + 1)) - 1);
    return { high, low, label, value: display ?? String(value) };
  }
  if (part === 'flg') {
    return [
      field(7, 6, 'Version'),
      field(5, 5, 'Block mode', byte & 0x20 ? 'Independent' : 'Linked'),
      field(4, 4, 'Block checksum', byte & 0x10 ? 'Present' : 'Absent'),
      field(3, 3, 'Content size', byte & 8 ? 'Present' : 'Absent'),
      field(2, 2, 'Content checksum', byte & 4 ? 'Present' : 'Absent'),
      field(1, 1, 'Reserved'),
      field(0, 0, 'Dictionary ID', byte & 1 ? 'Present' : 'Absent'),
    ];
  }
  const code = (byte >>> 4) & 7;
  const limit = BLOCK_LIMITS[code];
  return [
    field(7, 7, 'Reserved high bit'),
    field(6, 4, 'Block maximum', limit ? `${limit / 1024} KiB (code ${code})` : `Invalid code ${code}`),
    field(3, 0, 'Reserved low bits'),
  ];
}

// XXH32, seed zero. Only the unfinished 16-byte stripe is retained between blocks.
const P1 = 0x9e3779b1;
const P2 = 0x85ebca77;
const P3 = 0xc2b2ae3d;
const P4 = 0x27d4eb2f;
const P5 = 0x165667b1;

function rotate(value: number, shift: number) {
  return (value << shift) | (value >>> (32 - shift));
}

function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

class Hash32 {
  private lanes = new Uint32Array([P1 + P2, P2, 0, -P1]);
  private tail = new Uint8Array(16);
  private length = 0;

  private stripe(input: DataView, offset: number) {
    for (let i = 0; i < 4; i++) {
      const word = input.getUint32(offset + 4 * i, true);
      const sum = this.lanes[i] + Math.imul(word, P2);
      this.lanes[i] = Math.imul(rotate(sum, 13), P1);
    }
  }

  update(input: Uint8Array) {
    const pending = this.length % 16;
    this.length += input.length;
    let pos = 0;
    if (pending) {
      pos = Math.min(16 - pending, input.length);
      this.tail.set(input.subarray(0, pos), pending);
      if (pending + pos < 16) return;
      this.stripe(view(this.tail), 0);
    }
    const dv = view(input);
    for (; pos + 16 <= input.length; pos += 16) this.stripe(dv, pos);
    this.tail.set(input.subarray(pos));
  }

  digest() {
    const [a, b, c, d] = this.lanes;
    let hash = this.length >= 16 ? rotate(a, 1) + rotate(b, 7) + rotate(c, 12) + rotate(d, 18) : P5;
    hash += this.length;
    const remaining = this.length % 16;
    const dv = view(this.tail);
    let pos = 0;
    for (; pos + 4 <= remaining; pos += 4) {
      hash = Math.imul(rotate(hash + Math.imul(dv.getUint32(pos, true), P3), 17), P4);
    }
    for (; pos < remaining; pos++) {
      hash = Math.imul(rotate(hash + Math.imul(this.tail[pos], P5), 11), P1);
    }
    hash = Math.imul(hash ^ (hash >>> 15), P2);
    hash = Math.imul(hash ^ (hash >>> 13), P3);
    return (hash ^ (hash >>> 16)) >>> 0;
  }
}

function xxh32(bytes: Uint8Array) {
  const hash = new Hash32();
  hash.update(bytes);
  return hash.digest();
}

interface DecodeIssue {
  code: 'INVALID_BLOCK' | 'VERIFICATION_LIMIT' | 'DICTIONARY_REQUIRED';
  offset: number;
  message: string;
}

// Decode into reusable scratch space. The prefix contains the preceding block history.
// Matches may overlap their own output, so they are copied in ascending order.
function expand(
  input: Uint8Array, output: Uint8Array, prefix: number,
  blockLimit: number, budget: { remaining: number }, externalDictionary: boolean,
): number | DecodeIssue {
  let pos = 0;
  let written = 0;
  let lastMatch = -1;
  function length(nibble: number) {
    let size = nibble;
    if (nibble === 15) {
      let extra: number;
      do {
        if (pos === input.length) return -1;
        extra = input[pos++];
        size += extra;
      } while (extra === 255);
    }
    return size;
  }
  function invalid(message: string, offset: number): DecodeIssue {
    return { code: 'INVALID_BLOCK', message, offset };
  }
  function reserve(size: number, offset: number): DecodeIssue | undefined {
    if (written + size > blockLimit) return invalid('Decoded block exceeds the BD maximum.', offset);
    if (size > budget.remaining) {
      return { code: 'VERIFICATION_LIMIT', offset, message: 'Decoded data inspection reached its 64 MiB limit.' };
    }
    budget.remaining -= size;
  }

  while (pos < input.length) {
    const tokenOffset = pos;
    const token = input[pos++];
    const literals = length(token >>> 4);
    if (literals < 0 || pos + literals > input.length) return invalid('Incomplete literal run.', tokenOffset);
    const literalIssue = reserve(literals, tokenOffset);
    if (literalIssue) return literalIssue;
    output.set(input.subarray(pos, pos + literals), prefix + written);
    written += literals;
    pos += literals;
    if (pos === input.length) {
      if (lastMatch >= 0 && (literals < 5 || written - lastMatch < 12)) {
        return invalid('Invalid final literal run or final match position.', tokenOffset);
      }
      return written;
    }

    const offsetPos = pos;
    if (pos + 2 > input.length) return invalid('Incomplete match offset.', pos);
    const distance = input[pos] | (input[pos + 1] << 8);
    pos += 2;
    if (distance === 0) return invalid('Match offset is zero.', offsetPos);
    if (distance > prefix + written) {
      if (externalDictionary) {
        return { code: 'DICTIONARY_REQUIRED', offset: offsetPos, message: 'This match requires the external dictionary.' };
      }
      return invalid('Match offset exceeds the available history.', offsetPos);
    }
    const extra = length(token & 15);
    if (extra < 0) return invalid('Incomplete match length.', tokenOffset);
    const count = 4 + extra;
    const matchIssue = reserve(count, tokenOffset);
    if (matchIssue) return matchIssue;
    lastMatch = written;
    for (let i = 0; i < count; i++) {
      output[prefix + written] = output[prefix + written - distance];
      written++;
    }
  }
  return invalid('Missing final literal sequence.', input.length - 1);
}

export function parseLz4(bytes: Uint8Array): ParsedFile {
  const dv = view(bytes);
  const regions: Lz4Region[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  let cursor = 0;
  let frame = 0;
  let block: number | undefined;
  let blockCount = 0;
  const budget = { remaining: MAX_EXPANSION };
  let scratch = new Uint8Array(0);

  function report(code: string, message: string, start: number, end = start, severity: FormatDiagnostic['severity'] = 'error') {
    const last = bytes.length - 1;
    diagnostics.push({
      code, message, severity,
      ...(last >= 0 && { start: Math.min(start, last), end: Math.min(end, last) }),
    });
  }

  function take(part: Part, count: number, summary = '') {
    const start = cursor;
    cursor += Math.min(count, bytes.length - cursor);
    const [name, category, colorIndex] = parts[part];
    const region: Lz4Region = {
      id: `lz4-${start}`, start, end: cursor - 1, frame, block, part,
      name, category, colorIndex, summary,
    };
    if (cursor > start) regions.push(region);
    if (cursor - start < count) {
      region.summary = `Expected ${count} bytes, found ${cursor - start}.`;
      report('TRUNCATED_FIELD', `${name} is incomplete. ${region.summary}`, start, cursor - 1);
      return undefined;
    }
    return region;
  }

  function limitReached() {
    if (regions.length < MAX_REGIONS) return false;
    report('INSPECTION_LIMIT', 'Region display limit reached.', cursor, cursor, 'info');
    if (cursor < bytes.length) take('remainder', bytes.length - cursor, 'Beyond the inspection limit.');
    return true;
  }

  function field(region: Lz4Region, key: string, value: string): DecodedField {
    return { key, value, offset: region.start, length: region.end - region.start + 1 };
  }

  function checksum(part: 'hc' | 'bc' | 'cc', expected: number | undefined) {
    const width = part === 'hc' ? 1 : 4;
    const region = take(part, width);
    if (!region) return false;
    const stored = width === 1 ? bytes[region.start] : dv.getUint32(region.start, true);
    const actualHex = hexOffset(stored, width * 2);
    region.fields = [field(region, 'Stored', actualHex)];
    if (expected === undefined) {
      region.verification = 'unverified';
      region.summary = `${actualHex} · decoded content unavailable for verification`;
    } else {
      const expectedHex = hexOffset(expected, width * 2);
      region.fields.push({ key: 'Calculated', value: expectedHex });
      region.verification = stored === expected ? 'verified' : 'mismatch';
      region.summary = `${actualHex} · ${region.verification}`;
      if (stored !== expected) {
        report('CHECKSUM_MISMATCH', `${region.name} stores ${actualHex}, expected ${expectedHex}.`, region.start, region.end);
      }
    }
    return true;
  }

  function descriptorByte(part: 'flg' | 'bd') {
    const region = take(part, 1);
    if (!region) return undefined;
    const byte = bytes[region.start];
    region.fields = descriptorBits(part, byte).map(bit => field(region, bit.label, bit.value));
    region.summary = region.fields.map(item => `${item.key} ${item.value}`).join(' · ');
    return byte;
  }

  function parseFrame() {
    const start = cursor;
    const magic = take('magic', 4, 'Standard LZ4 frame signature, 04 22 4D 18.');
    if (!magic) return false;
    if (dv.getUint32(start, true) !== MAGIC) {
      magic.summary = 'Invalid LZ4 frame signature.';
      report('BAD_MAGIC', magic.summary, start, start + 3);
      return false;
    }
    const flg = descriptorByte('flg');
    if (flg === undefined) return false;
    if ((flg >>> 6) !== 1 || (flg & 2) !== 0) {
      report('INVALID_FLG', 'FLG requires version 1 and a clear reserved bit.', start + 4);
      return false;
    }
    const bd = descriptorByte('bd');
    if (bd === undefined) return false;
    const maxBlock = BLOCK_LIMITS[(bd >>> 4) & 7];
    if (!maxBlock || (bd & 0x8f) !== 0) {
      report('INVALID_BD', 'BD requires size code 4–7 and clear reserved bits.', start + 5);
      return false;
    }
    let declared: bigint | undefined;
    if (flg & 8) {
      const size = take('size', 8);
      if (!size) return false;
      declared = dv.getBigUint64(size.start, true);
      size.summary = `${declared} decoded bytes`;
      size.fields = [field(size, 'Content size', declared.toString())];
    }
    if (flg & 1) {
      const dict = take('dict', 4);
      if (!dict) return false;
      dict.summary = hexOffset(dv.getUint32(dict.start, true), 8);
      dict.fields = [field(dict, 'Dictionary ID', dict.summary)];
    }
    const headerHash = xxh32(bytes.subarray(start + 4, cursor));
    if (!checksum('hc', (headerHash >>> 8) & 255)) return false;

    const independent = Boolean(flg & 0x20);
    const contentHash = flg & 4 ? new Hash32() : undefined;
    let history: Uint8Array = bytes.subarray(0, 0);
    let decodedSize = 0;
    let contentKnown = true;
    const externalDictionary = Boolean(flg & 1);

    function inspectContent(body: Lz4Region, input: Uint8Array, stored: boolean) {
      let decoded = input;
      if (!stored) {
        // Each length-extension byte can add at most 255 decoded bytes.
        const capacity = history.length + Math.min(maxBlock, budget.remaining, input.length * 255);
        if (scratch.length < capacity) scratch = new Uint8Array(capacity);
        scratch.set(history);
        const result = expand(input, scratch, history.length, maxBlock, budget, externalDictionary);
        if (typeof result !== 'number') {
          contentKnown = false;
          const offset = body.start + result.offset;
          report(result.code, result.message, offset, offset, result.code === 'INVALID_BLOCK' ? 'error' : 'info');
          return;
        }
        decoded = scratch.subarray(history.length, history.length + result);
        body.summary = `${input.length} stored bytes → ${result} decoded bytes`;
      }

      contentHash?.update(decoded);
      decodedSize += decoded.length;
      if (independent || decoded.length === 0) return;

      if (!stored) {
        const end = history.length + decoded.length;
        history = scratch.subarray(Math.max(0, end - WINDOW), end);
      } else if (decoded.length >= WINDOW || history.length === 0) {
        history = decoded.subarray(Math.max(0, decoded.length - WINDOW));
      } else {
        const keep = history.subarray(Math.max(0, history.length + decoded.length - WINDOW));
        if (scratch.length < WINDOW) scratch = new Uint8Array(WINDOW);
        scratch.set(keep);
        scratch.set(decoded, keep.length);
        history = scratch.subarray(0, keep.length + decoded.length);
      }
    }

    let index = 0;
    while (true) {
      if (limitReached()) return false;
      if (cursor === bytes.length) {
        report('MISSING_ENDMARK', 'The frame ends before its four-byte EndMark.', cursor);
        return false;
      }
      if (cursor + 4 <= bytes.length && dv.getUint32(cursor, true) === 0) {
        block = undefined;
        take('end', 4, '0x00000000 terminates the data block sequence.');
        if (contentKnown && declared !== undefined && declared !== BigInt(decodedSize)) {
          report('CONTENT_SIZE_MISMATCH', `Declared ${declared} decoded bytes, found ${decodedSize}.`, start + 6, start + 13);
        }
        return !contentHash || checksum('cc', contentKnown ? contentHash.digest() : undefined);
      }

      block = ++index;
      const word = take('word', 4);
      if (!word) return false;
      blockCount++;
      const sizeWord = dv.getUint32(word.start, true);
      const stored = sizeWord >= 0x80000000;
      const length = sizeWord & 0x7fffffff;
      const mode = stored ? 'Uncompressed' : 'Compressed';
      word.colorIndex = stored ? parts.raw[2] : parts.packed[2];
      word.summary = `${mode} · ${length} stored bytes`;
      word.fields = [field(word, 'Encoding', mode), field(word, 'Stored length', String(length))];
      if (length > maxBlock) {
        report('BLOCK_TOO_LARGE', `Block declares ${length} bytes, above the ${maxBlock}-byte maximum.`, word.start, word.end);
        return false;
      }
      const input = bytes.subarray(cursor, cursor + length);
      if (length > 0) {
        const body = take(stored ? 'raw' : 'packed', length, word.summary);
        if (!body) return false;
        if (contentKnown) inspectContent(body, input, stored);
      }
      if ((flg & 0x10) && !checksum('bc', xxh32(input))) return false;
    }
  }

  do {
    block = undefined;
    if (frame > 0 && cursor + 4 <= bytes.length) {
      const signature = dv.getUint32(cursor, true);
      if (signature >= 0x184d2a50 && signature <= 0x184d2a5f) {
        if (limitReached()) break;
        const header = take('skip', 8, 'Skippable frame header.');
        if (!header) break;
        const length = dv.getUint32(header.start + 4, true);
        header.summary = `Skippable frame · ${length} user bytes`;
        if (length && !take('skip', length, 'User data outside the compressed stream.')) break;
        continue;
      }
    }
    if (frame > 0 && !detectLz4(bytes.subarray(cursor))) {
      report('TRAILING_DATA', 'Unrecognized bytes follow the frame.', cursor, bytes.length - 1, 'warning');
      take('remainder', bytes.length - cursor, 'Trailing data after the frame.');
      break;
    }
    frame++;
    if (!parseFrame()) {
      block = undefined;
      if (cursor < bytes.length) take('remainder', bytes.length - cursor, 'Unparsed after a framing error.');
      break;
    }
  } while (cursor < bytes.length);

  const totals = new Map<Part, number>();
  for (const r of regions) totals.set(r.part, (totals.get(r.part) ?? 0) + r.end - r.start + 1);
  return {
    formatId: 'lz4',
    formatName: 'LZ4 Frame',
    summary: `${frame} frame${frame === 1 ? '' : 's'} · ${blockCount} data block${blockCount === 1 ? '' : 's'}`,
    regions,
    diagnostics,
    bloat: Array.from(totals, ([part, count]) => ({
      label: parts[part][0], bytes: count, colorIndex: parts[part][2],
      regionId: regions.find(r => r.part === part)?.id,
    })),
  };
}
