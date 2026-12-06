import type { ByteRegion, ColorIndex, DecodedField, ParsedFile } from '../../core/types';

export function detect(bytes: Uint8Array, _fileName?: string) {
  return bytes[0] === 0x50 && bytes[1] === 0x41 && bytes[2] === 0x43 && bytes[3] === 0x4b;
}

class ParseError extends Error {
  constructor(readonly code: string, message: string, readonly offset: number) {
    super(message);
  }
}

// DEFLATE block boundaries are bit-aligned. Walk the tokens and count their
// expanded lengths without allocating an inflated buffer or resolving deltas.
class Bits {
  constructor(readonly bytes: Uint8Array, public bit: number) {}

  fail(message: string): never {
    throw new ParseError('INVALID_ZLIB', message, Math.floor(this.bit / 8));
  }

  read(width: number) {
    if (this.bit + width > this.bytes.length * 8) this.fail('Truncated DEFLATE block.');
    let value = 0;
    for (let n = 0; n < width; n++, this.bit++) {
      value |= ((this.bytes[Math.floor(this.bit / 8)] >> (this.bit % 8)) & 1) << n;
    }
    return value;
  }
}

// Canonical Huffman codes, keyed with a leading sentinel bit to retain width.
function alphabet(lengths: number[], allowSingle = true) {
  const counts = Array<number>(16).fill(0);
  for (const width of lengths) if (width) counts[width]++;
  const next = Array<number>(16).fill(0);
  let remaining = 1;
  for (let width = 1; width <= 15; width++) {
    remaining = remaining * 2 - counts[width];
    next[width] = (next[width - 1] + counts[width - 1]) * 2;
  }
  const codes = new Map<number, number>();
  lengths.forEach((width, symbol) => {
    if (width) codes.set((1 << width) + next[width]++, symbol);
  });
  const valid = remaining === 0 || (allowSingle && codes.size === 1 && counts[1] === 1);
  return { codes, valid };
}

function symbol(bits: Bits, tree: ReturnType<typeof alphabet>) {
  let code = 1;
  for (let width = 1; width <= 15; width++) {
    code = code * 2 + bits.read(1);
    const value = tree.codes.get(code);
    if (value !== undefined) return value;
  }
  return bits.fail('Invalid Huffman code.');
}

const fixedLiteral = alphabet(Array.from({ length: 288 }, (_, i) => {
  if (i < 144) return 8;
  if (i < 256) return 9;
  return i < 280 ? 7 : 8;
}));
const fixedDistance = alphabet(Array<number>(32).fill(5));

function dynamicTrees(bits: Bits) {
  const literals = bits.read(5) + 257;
  const distances = bits.read(5) + 1;
  const widths = bits.read(4) + 4;
  if (literals > 286) bits.fail('Too many literal codes.');
  const order = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
  const lens = Array<number>(19).fill(0);
  for (let i = 0; i < widths; i++) lens[order[i]] = bits.read(3);
  const lengthsTree = alphabet(lens, false);
  if (!lengthsTree.valid) bits.fail('Invalid code-length alphabet.');
  const lengths: number[] = [];
  while (lengths.length < literals + distances) {
    const value = symbol(bits, lengthsTree);
    if (value < 16) {
      lengths.push(value);
      continue;
    }
    if (value === 16 && !lengths.length) bits.fail('Missing code length to repeat.');
    const previous = value === 16 ? lengths[lengths.length - 1] : 0;
    const repeat = value === 18 ? bits.read(7) + 11 : bits.read(value === 16 ? 2 : 3) + 3;
    if (lengths.length + repeat > literals + distances) bits.fail('Code-length repeat exceeds alphabet.');
    for (let i = 0; i < repeat; i++) lengths.push(previous);
  }
  const literal = alphabet(lengths.slice(0, literals));
  const distance = alphabet(lengths.slice(literals));
  if (!lengths[256] || !literal.valid || (distance.codes.size && !distance.valid)) {
    bits.fail('Invalid DEFLATE alphabet.');
  }
  return [literal, distance];
}

const lengthBases = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31,
  35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];

function scanStream(bytes: Uint8Array, start: number) {
  const method = bytes[start];
  const flags = bytes[start + 1];
  const bits = new Bits(bytes, start * 8);
  if (flags === undefined || (method & 15) !== 8 || method >> 4 > 7 ||
      (flags & 32) || (method * 256 + flags) % 31) bits.fail('Invalid zlib header.');
  bits.bit += 16;
  let expanded = 0;
  let final = 0;
  do {
    final = bits.read(1);
    const kind = bits.read(2);
    if (kind === 3) bits.fail('Reserved DEFLATE block type.');
    if (kind === 0) {
      bits.bit = Math.ceil(bits.bit / 8) * 8;
      const size = bits.read(16);
      if ((size ^ bits.read(16)) !== 65535) bits.fail('Stored block lengths disagree.');
      if (bits.bit + size * 8 > bytes.length * 8) bits.fail('Truncated stored block.');
      bits.bit += size * 8;
      expanded += size;
      continue;
    }
    const [literal, distance] = kind === 1 ? [fixedLiteral, fixedDistance] : dynamicTrees(bits);
    while (true) {
      const token = symbol(bits, literal);
      if (token === 256) break;
      if (token < 256) {
        expanded++;
        continue;
      }
      if (token > 285) bits.fail('Reserved length code.');
      const extra = token === 285 ? 0 : Math.max(0, Math.floor((token - 261) / 4));
      const length = lengthBases[token - 257] + bits.read(extra);
      const dist = symbol(bits, distance);
      if (dist > 29) bits.fail('Reserved distance code.');
      const distBits = Math.max(0, (dist >> 1) - 1);
      const base = dist < 2 ? dist + 1 : ((2 + (dist & 1)) << distBits) + 1;
      const back = base + bits.read(distBits);
      if (back > expanded || back > 2 ** (8 + (method >> 4))) bits.fail('Invalid back-reference.');
      expanded += length;
    }
  } while (!final);
  const next = Math.ceil(bits.bit / 8) + 4; // Adler-32 follows the last block.
  if (next > bytes.length) bits.fail('Truncated zlib checksum.');
  return { next, expanded };
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
}

function rotate(value: number, count: number) {
  return (value << count) | (value >>> (32 - count));
}

// Web Crypto is asynchronous. Process one SHA-1 block at a time so the
// synchronous plugin API can verify the trailer without copying the pack.
function sha1(bytes: Uint8Array) {
  const state = Uint32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0);
  const words = new Uint32Array(80);
  const padded = Math.ceil((bytes.length + 9) / 64) * 64;
  for (let pos = 0; pos < padded; pos += 64) {
    words.fill(0, 0, 16);
    for (let i = 0; i < 64; i++) {
      const at = pos + i;
      let byte = bytes[at] ?? 0;
      if (at === bytes.length) byte = 128;
      if (at >= padded - 8) byte = Math.floor(bytes.length * 8 / 256 ** (padded - 1 - at)) & 255;
      words[i >> 2] |= byte << (24 - (i % 4) * 8);
    }
    let [a, b, c, d, e] = state;
    for (let i = 0; i < 80; i++) {
      if (i >= 16) words[i] = rotate(words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16], 1);
      const group = Math.floor(i / 20);
      const constant = SHA_CONSTANTS[group];
      let f = b ^ c ^ d;
      if (group === 0) f = (b & c) | (~b & d);
      if (group === 2) f = (b & c) | (b & d) | (c & d);
      const next = (rotate(a, 5) + f + e + constant + words[i]) | 0;
      e = d;
      d = c;
      c = rotate(b, 30);
      b = a;
      a = next;
    }
    [a, b, c, d, e].forEach((value, i) => { state[i] += value; });
  }
  return Array.from(state, word => word.toString(16).padStart(8, '0')).join('');
}

const SHA_CONSTANTS = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];
const types = ['', 'commit', 'tree', 'blob', 'tag', '', 'OFS_DELTA', 'REF_DELTA'];
const colors: ColorIndex[] = [1, 2, 3, 4, 5, 1, 6, 6];

export function parse(bytes: Uint8Array): ParsedFile {
  const result: ParsedFile = {
    formatId: 'gitpack', formatName: 'Git Packfile', summary: 'Incomplete PACK header.',
    regions: [], diagnostics: [], bloat: [],
  };
  function issue(code: string, message: string, start: number, end = start) {
    const clamp = (offset: number) => Math.max(0, Math.min(bytes.length - 1, offset));
    result.diagnostics.push({
      code, message, severity: 'error',
      ...(bytes.length ? { start: clamp(start), end: clamp(end) } : {}),
    });
  }
  function region(id: string, name: string, start: number, end: number, category: ByteRegion['category'],
    colorIndex: ColorIndex, summary: string, fields?: DecodedField[]) {
    if (end < start) return;
    result.regions.push({ id, name, start, end, category, colorIndex, summary, fields });
    result.bloat.push({ label: name, bytes: end - start + 1, colorIndex, regionId: id });
  }
  const headerFields: DecodedField[] = [];
  region('header', 'PACK header', 0, Math.min(11, bytes.length - 1), 'header', 1,
    'Signature, version and object count in network byte order.', headerFields);
  if (bytes.length < 12) {
    issue('SHORT_HEADER', 'PACK requires a 12-byte header.', 0, 11);
    return result;
  }
  if (!detect(bytes)) {
    issue('BAD_MAGIC', 'Expected the PACK signature.', 0, 3);
    result.summary = 'Invalid PACK signature.';
    return result;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const version = view.getUint32(4);
  const count = view.getUint32(8);
  headerFields.push(
    { key: 'Magic', value: 'PACK', offset: 0, length: 4 },
    { key: 'Version', value: String(version), offset: 4, length: 4 },
    { key: 'Object count', value: String(count), offset: 8, length: 4 },
  );
  result.summary = `PACK v${version} · ${count} declared objects`;
  if (version !== 2 && version !== 3) {
    issue('BAD_VERSION', `Unsupported pack version ${version}.`, 4, 7);
    return result;
  }

  const starts = new Map<number, number>();
  let pos = 12;
  function readByte() {
    if (pos >= bytes.length) throw new ParseError('SHORT_OBJECT', 'Truncated object header.', pos);
    return bytes[pos++];
  }
  try {
    for (let i = 0; i < count; i++) {
      const start = pos;
      // The workbench retains regions for interaction. Bound metadata growth.
      if (i === 10000) {
        const offset = Math.min(start, bytes.length - 1);
        result.diagnostics.push({
          severity: 'warning', code: 'OBJECT_LIMIT',
          message: 'Inspection stopped after 10,000 objects.', start: offset, end: offset,
        });
        return result;
      }
      let byte = readByte();
      const type = (byte >> 4) & 7;
      if (!types[type]) throw new ParseError('BAD_TYPE', `Reserved object type ${type}.`, start);
      let size = byte & 15;
      let weight = 16;
      while (byte & 128) {
        byte = readByte();
        size += (byte & 127) * weight;
        if (!Number.isSafeInteger(size) || weight > Number.MAX_SAFE_INTEGER) {
          throw new ParseError('BAD_SIZE', 'Object size exceeds integer precision.', pos - 1);
        }
        weight *= 128;
      }
      const label = `#${i + 1} ${types[type]}`;
      const id = `object-${i + 1}`;
      region(id, label, start, pos - 1, 'metadata', colors[type],
        `${size} bytes of ${type >= 6 ? 'delta instructions' : 'object content'} before compression.`, [
          { key: 'Type', value: types[type], offset: start, length: 1 },
          { key: 'Inflated size', value: String(size), offset: start, length: pos - start },
        ]);
      const baseStart = pos;
      if (type === 6) {
        byte = readByte();
        let distance = byte & 127;
        while (byte & 128) {
          byte = readByte();
          distance = (distance + 1) * 128 + (byte & 127);
          if (!Number.isSafeInteger(distance)) throw new ParseError('BAD_BASE', 'Delta offset overflow.', pos - 1);
        }
        const target = start - distance;
        const base = starts.get(target);
        if (base === undefined) issue('BAD_BASE', 'Delta base does not point to an earlier object header.', baseStart, pos - 1);
        region(id + '-base', 'Base offset', baseStart, pos - 1, 'index', 6,
          `${distance} bytes back to ${base === undefined ? 'an invalid base' : 'object #' + base}.`,
          [{ key: 'Base position', value: String(target), offset: baseStart, length: pos - baseStart }]);
      } else if (type === 7) {
        if (pos + 20 > bytes.length) throw new ParseError('SHORT_BASE', 'Incomplete SHA-1 base ID.', pos);
        pos += 20;
        region(id + '-base', 'Base object ID', baseStart, pos - 1, 'index', 6, hex(bytes.subarray(baseStart, pos)));
      }
      const stream = scanStream(bytes, pos);
      if (size !== stream.expanded) issue('SIZE_MISMATCH', `Stream expands to ${stream.expanded} bytes, header declares ${size}.`, start, baseStart - 1);
      region(id + '-stream', label + ' · zlib', pos, stream.next - 1, 'payload', colors[type],
        `${stream.next - pos} compressed bytes encode ${stream.expanded} bytes.`);
      starts.set(start, i + 1);
      pos = stream.next;
    }
  } catch (error) {
    if (!(error instanceof ParseError)) throw error;
    issue(error.code, error.message, error.offset);
    return result;
  }

  const trailer = Math.max(pos, bytes.length - 20);
  if (pos < trailer) {
    issue('EXTRA_DATA', 'Unexpected data between the declared objects and checksum.', pos, trailer - 1);
    region('extra', 'Extra bytes', pos, trailer - 1, 'padding', 8, 'Outside the declared object sequence.');
  }
  const digest = hex(bytes.subarray(trailer));
  region('trailer', 'SHA-1 trailer', trailer, bytes.length - 1, 'trailer', 7, digest,
    [{ key: 'SHA-1', value: digest, offset: trailer, length: bytes.length - trailer }]);
  if (bytes.length - trailer !== 20) issue('SHORT_TRAILER', 'Expected a 20-byte pack checksum.', trailer, bytes.length - 1);
  else if (digest !== sha1(bytes.subarray(0, trailer))) issue('BAD_SHA1', 'SHA-1 does not match the preceding pack bytes.', trailer, bytes.length - 1);
  return result;
}
