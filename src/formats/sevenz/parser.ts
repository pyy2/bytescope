import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hex2, hexOffset } from '../../core/rangeIndex';
import { crc32 } from '../png/parser';

export const signature = [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c] as const;
const HEADER_SIZE = 32;

export function detectSevenZ(bytes: Uint8Array, _fileName?: string): boolean {
  return signature.every((byte, i) => bytes[i] === byte);
}

interface Checksum {
  stored: number;
  calculated?: number;
}

export interface SevenZData {
  version?: string;
  startCRC?: Checksum;
  nextCRC?: Checksum;
  nextOffset?: string;
  nextSize?: string;
  nextStart?: string;
  kind?: 'Plain header' | 'Encoded header' | 'Empty archive';
}

const propertyNames = [
  'End', 'Header', 'ArchiveProperties', 'AdditionalStreamsInfo', 'MainStreamsInfo',
  'FilesInfo', 'PackInfo', 'UnPackInfo', 'SubStreamsInfo', 'Size', 'CRC', 'Folder',
  'CodersUnPackSize', 'NumUnPackStream', 'EmptyStream', 'EmptyFile', 'Anti', 'Name',
  'CTime', 'ATime', 'MTime', 'WinAttributes', 'Comment', 'EncodedHeader', 'StartPos', 'Dummy',
];

class HeaderIssue extends Error {
  constructor(readonly code: string, message: string, readonly offset: number) {
    super(message);
  }
}

// Read only within the declared next header. Each record covers its ID and operands,
// stopping before the next ID. Scopes distinguish the nested kEnd records.
class HeaderReader {
  readonly records: ByteRegion[] = [];
  private operations = 0;
  private pos: number;

  constructor(private bytes: Uint8Array, start: number, private stop: number) {
    this.pos = start;
  }

  private take(size: number): number {
    const start = this.pos;
    if (size > this.stop - start) {
      throw new HeaderIssue('SHORT_PROPERTY', 'Property extends past the available next header.', start);
    }
    if (++this.operations > 65536) this.limit();
    this.pos += size;
    return start;
  }

  private limit(): never {
    throw new HeaderIssue('HEADER_INSPECTION_LIMIT', 'Reached the property inspection limit.', this.pos);
  }

  private byte(): number {
    return this.bytes[this.take(1)];
  }

  private uint(): bigint {
    const first = this.byte();
    let value = 0n;
    let mask = 0x80;
    for (let i = 0; i < 8; i++, mask >>= 1) {
      const shift = BigInt(i * 8);
      if ((first & mask) === 0) return value | (BigInt(first & (mask - 1)) << shift);
      value |= BigInt(this.byte()) << shift;
    }
    return value;
  }

  private count(): number {
    const n = this.uint();
    if (n > BigInt(Number.MAX_SAFE_INTEGER)) this.limit();
    return Number(n);
  }

  private record(scope: string): number {
    if (this.records.length >= 512) this.limit();
    const start = this.pos;
    const id = this.count();
    const label = propertyNames[id] ? 'k' + propertyNames[id] : 'Property ' + hexOffset(id, 2);
    const previous = this.records.at(-1);
    if (previous) previous.end = start - 1;
    this.records.push({
      id: 'property-' + start,
      name: label,
      category: 'index',
      colorIndex: id === 0 ? 8 : 3,
      start,
      end: this.pos - 1,
      summary: scope,
      fields: [{ key: 'Property ID', value: hexOffset(id, 2), offset: start, length: this.pos - start }],
    });
    return id;
  }

  private describe(text: string) {
    this.records[this.records.length - 1].summary += ' · ' + text;
  }

  private unexpected(): never {
    const last = this.records[this.records.length - 1];
    throw new HeaderIssue('UNEXPECTED_PROPERTY', last.name + ' is unexpected in ' + last.summary + '.', last.start);
  }

  private sizes(count: number) {
    for (let i = 0; i < count; i++) {
      const size = this.uint();
      if (i < 3) this.describe(size + ' B');
    }
  }

  // Optional CRC vectors use a high-bit-first bitmap when only some digests exist.
  private digests(count: number, defined?: boolean[]) {
    const all = this.byte() !== 0;
    const bitmap = all ? 0 : this.take(Math.ceil(count / 8));
    let present = all ? count : 0;
    if (!all || defined) {
      if (count > 65536) this.limit();
      for (let i = 0; i < count; i++) {
        const bit = all || Boolean(this.bytes[bitmap + (i >> 3)] & (0x80 >> (i & 7)));
        if (!all && bit) present++;
        if (defined) defined[i] = bit;
      }
    }
    this.take(present * 4);
    this.describe('Stored CRCs: ' + present);
  }

  private packInfo() {
    const position = this.uint();
    const count = this.count();
    this.describe(`Packed streams: ${count} at +${position}`);
    let id = this.record('PackInfo');
    if (id === 9) {
      this.sizes(count);
      id = this.record('PackInfo');
    }
    if (id === 10) {
      this.digests(count);
      id = this.record('PackInfo');
    }
    if (id !== 0) this.unexpected();
  }

  private folder(): number {
    const coders = this.count();
    let inputs = 0;
    let outputs = 0;
    for (let i = 0; i < coders; i++) {
      const flags = this.byte();
      const length = flags & 15;
      if (!length || (flags & 0xc0)) {
        throw new HeaderIssue('INVALID_CODER', 'Invalid coder flags or empty method ID.', this.pos - 1);
      }
      const method = this.take(length);
      if (i === 0 && this.records.at(-1)!.summary.length < 128) {
        const id = Array.from(this.bytes.subarray(method, method + length), hex2).join('');
        const names: Record<string, string> = { '00': 'Copy', '21': 'LZMA2', '030101': 'LZMA', '06F10701': 'AES' };
        this.describe(names[id] ?? 'Method ' + id);
      }
      inputs += flags & 0x10 ? this.count() : 1;
      outputs += flags & 0x10 ? this.count() : 1;
      if (flags & 0x20) this.take(this.count());
    }
    const pairs = outputs - 1;
    const packed = inputs - pairs;
    if (pairs < 0 || packed < 1) {
      throw new HeaderIssue('INVALID_FOLDER', 'Folder has inconsistent stream counts.', this.pos - 1);
    }
    for (let i = 0; i < pairs; i++) {
      this.uint(); // Bound input and output indices.
      this.uint();
    }
    if (packed > 1) {
      for (let i = 0; i < packed; i++) this.uint();
    }
    return outputs;
  }

  private unpackInfo(): boolean[] {
    if (this.record('UnPackInfo') !== 11) this.unexpected();
    const folders = this.count();
    if (this.byte() !== 0) {
      throw new HeaderIssue('EXTERNAL_FOLDERS', 'Folder descriptions are stored in another stream.', this.pos - 1);
    }
    this.describe('Folders: ' + folders);
    let outputs = 0;
    // Grow from consumed folder records, never allocate from an unchecked count.
    const hasCRC: boolean[] = [];
    for (let i = 0; i < folders; i++) {
      outputs += this.folder();
      hasCRC.push(false);
    }
    if (this.record('UnPackInfo') !== 12) this.unexpected();
    this.sizes(outputs);
    let id = this.record('UnPackInfo');
    if (id === 10) {
      this.digests(folders, hasCRC);
      id = this.record('UnPackInfo');
    }
    if (id !== 0) this.unexpected();
    return hasCRC;
  }

  private subStreams(hasCRC: boolean[]) {
    let id = this.record('SubStreamsInfo');
    let sizes = 0;
    let digests = 0;
    for (const defined of hasCRC) {
      const count = id === 13 ? this.count() : 1;
      sizes += Math.max(0, count - 1);
      if (count !== 1 || !defined) digests += count;
    }
    if (id === 13) id = this.record('SubStreamsInfo');
    if (id === 9) {
      this.sizes(sizes);
      id = this.record('SubStreamsInfo');
    }
    if (id === 10) {
      this.digests(digests);
      id = this.record('SubStreamsInfo');
    }
    if (id !== 0) this.unexpected();
  }

  private streams(scope: string) {
    let id = this.record(scope);
    if (id === 6) {
      this.packInfo();
      id = this.record(scope);
    }
    let hasCRC: boolean[] = [];
    if (id === 7) {
      hasCRC = this.unpackInfo();
      id = this.record(scope);
    }
    if (id === 8) {
      this.subStreams(hasCRC);
      id = this.record(scope);
    }
    if (id !== 0) this.unexpected();
  }

  private properties(scope: string) {
    let id = this.record(scope);
    while (id !== 0) {
      const size = this.count();
      const start = this.take(size);
      this.describe(size + ' B');
      if (scope === 'FilesInfo' && id === 17 && size > 1 && this.bytes[start] === 0) {
        const preview = this.bytes.subarray(start + 1, start + Math.min(size, 129));
        const name = new TextDecoder('utf-16le').decode(preview).split('\0')[0];
        this.describe(name);
      }
      id = this.record(scope);
    }
  }

  read() {
    const root = this.record('Next header');
    if (root === 23) {
      this.streams('EncodedHeader');
    } else if (root === 1) {
      let id = this.record('Header');
      if (id === 2) {
        this.properties('ArchiveProperties');
        id = this.record('Header');
      }
      for (const streamId of [3, 4]) {
        if (id === streamId) {
          this.streams(propertyNames[id]);
          id = this.record('Header');
        }
      }
      if (id === 5) {
        this.describe('Files: ' + this.uint());
        this.properties('FilesInfo');
        id = this.record('Header');
      }
      if (id !== 0) this.unexpected();
    } else {
      this.unexpected();
    }
    if (this.pos < this.stop) {
      throw new HeaderIssue('EXTRA_HEADER_BYTES', 'Bytes remain after the final kEnd.', this.pos);
    }
  }
}

export function parseSevenZ(bytes: Uint8Array): ParsedFile {
  const data: SevenZData = {};
  const result: ParsedFile = {
    formatId: 'sevenz',
    formatName: '7-Zip Archive',
    summary: 'Incomplete 7-Zip signature header.',
    regions: [],
    diagnostics: [],
    bloat: [],
    data,
  };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const length = bytes.length;
  function report(code: string, message: string, start: number, end: number, severity: FormatDiagnostic['severity'] = 'error') {
    result.diagnostics.push({ code, message, severity, ...(length ? { start, end } : {}) });
  }
  function add(region: ByteRegion) {
    result.regions.push(region);
    result.bloat.push({
      label: region.name,
      bytes: region.end - region.start + 1,
      colorIndex: region.colorIndex,
      regionId: region.id,
    });
  }

  const mismatch = signature.findIndex((byte, i) => i < length && byte !== bytes[i]);
  if (mismatch !== -1) {
    result.summary = 'Invalid 7-Zip signature.';
    report('BAD_SIGNATURE', result.summary, mismatch, mismatch);
    return result;
  }

  const fields: DecodedField[] = [];
  function field(key: string, offset: number, size: number, value: string) {
    fields.push({ key, offset, length: size, value });
  }
  if (length >= 6) field('Signature', 0, 6, signature.map(hex2).join(' '));
  if (length >= 8) {
    data.version = bytes[6] + '.' + bytes[7];
    field('ArchiveVersion', 6, 2, data.version);
    if (bytes[6] !== 0) report('UNKNOWN_VERSION', 'Unrecognized archive major version.', 6, 6, 'warning');
  }
  if (length >= 12) {
    data.startCRC = { stored: view.getUint32(8, true) };
    field('StartHeaderCRC', 8, 4, hexOffset(data.startCRC.stored, 8));
  }
  if (length >= 20) {
    const offset = view.getBigUint64(12, true);
    data.nextOffset = String(offset);
    data.nextStart = String(BigInt(HEADER_SIZE) + offset);
    field('NextHeaderOffset', 12, 8, data.nextOffset);
  }
  if (length >= 28) {
    data.nextSize = String(view.getBigUint64(20, true));
    field('NextHeaderSize', 20, 8, data.nextSize);
  }
  if (length >= HEADER_SIZE) {
    data.nextCRC = { stored: view.getUint32(28, true) };
    field('NextHeaderCRC', 28, 4, hexOffset(data.nextCRC.stored, 8));
  }
  if (length) {
    add({
      id: 'signature', name: 'SignatureHeader', start: 0, end: Math.min(HEADER_SIZE, length) - 1,
      category: 'header', colorIndex: 1, summary: 'Archive signature, version, checksums and next-header pointer.',
      fields,
    });
  }
  if (length < HEADER_SIZE) {
    report('SHORT_SIGNATURE_HEADER', `SignatureHeader requires 32 bytes, found ${length}.`, 0, length - 1);
    return result;
  }

  function verify(check: Checksum, offset: number, start: number, stop: number, name: string) {
    check.calculated = crc32(bytes, start, stop);
    if (check.calculated !== check.stored) {
      report(name + '_CRC_MISMATCH', `Stored CRC ${hexOffset(check.stored, 8)} differs from calculated ${hexOffset(check.calculated, 8)}.`, offset, offset + 3);
    }
  }
  verify(data.startCRC!, 8, 12, HEADER_SIZE, 'START_HEADER');
  const start = BigInt(data.nextStart!);
  const size = BigInt(data.nextSize!);
  const stop = start + size;
  const available = BigInt(length);
  const packedStop = start > available ? length : Number(start);
  if (packedStop > HEADER_SIZE) {
    add({
      id: 'packed', name: 'Packed area', start: HEADER_SIZE, end: packedStop - 1,
      category: 'payload', colorIndex: 5, summary: 'Available bytes between the signature and the declared next header.',
    });
  }
  result.summary = `7-Zip v${data.version} · ${size} B next header at byte ${start}.`;
  if (start > available) {
    report('NEXT_HEADER_OFFSET_OUT_OF_RANGE', `Next header begins at byte ${start}, past EOF at ${length}.`, 12, 19);
    return result;
  }
  if (stop > available) {
    report('SHORT_NEXT_HEADER', `Next header declares ${size} bytes, with ${available - start} available.`, 20, 27);
  } else {
    verify(data.nextCRC!, 28, Number(start), Number(stop), 'NEXT_HEADER');
  }

  const nextStop = stop > available ? length : Number(stop);
  if (Number(start) < nextStop) {
    const reader = new HeaderReader(bytes, Number(start), nextStop);
    try {
      reader.read();
    } catch (issue) {
      if (!(issue instanceof HeaderIssue)) throw issue;
      const at = Math.min(issue.offset, nextStop - 1);
      const severity = ['HEADER_INSPECTION_LIMIT', 'EXTERNAL_FOLDERS'].includes(issue.code) ? 'info' : 'warning';
      report(issue.code, issue.message, at, at, severity);
    }
    const root = reader.records[0]?.name;
    if (root === 'kHeader') data.kind = 'Plain header';
    if (root === 'kEncodedHeader') data.kind = 'Encoded header';
    add({
      id: 'next', name: 'Next header', start: Number(start), end: nextStop - 1,
      category: 'index', colorIndex: 3, summary: data.kind ?? 'Unknown header type',
      children: reader.records,
    });
  } else if (size === 0n) {
    data.kind = 'Empty archive';
  }
  if (stop < available) {
    add({
      id: 'trailing', name: 'Trailing bytes', start: Number(stop), end: length - 1,
      category: 'trailer', colorIndex: 7, summary: 'Bytes beyond the declared archive boundary.',
    });
    report('TRAILING_DATA', `${available - stop} bytes follow the next header.`, Number(stop), length - 1, 'warning');
  }
  return result;
}
