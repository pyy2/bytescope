import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export const detect = (bytes: Uint8Array, _fileName?: string) => bytes[0] === 0x1f && bytes[1] === 0x8b;
export const flagNames = ['FTEXT', 'FHCRC', 'FEXTRA', 'FNAME', 'FCOMMENT', 'RSV5', 'RSV6', 'RSV7'];
const systems = ['FAT', 'Amiga', 'VMS', 'Unix', 'VM/CMS', 'Atari TOS', 'HPFS',
  'Macintosh', 'Z-System', 'CP/M', 'TOPS-20', 'NTFS', 'QDOS', 'Acorn RISCOS'];
const crcTable = Uint32Array.from({ length: 256 }, (_, index) => {
  let crc = index;
  for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  return crc;
});
const updateCrc = (crc: number, byte: number) => (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];

class ParseIssue extends Error {
  constructor(readonly code: string, message: string, readonly offset: number) { super(message); }
}

class BitReader {
  constructor(readonly bytes: Uint8Array, public bit: number) {}
  fail(message: string, code = 'deflate', bit = this.bit - 1): never {
    throw new ParseIssue(code, message, Math.floor(bit / 8));
  }
  read(count: number): number {
    if (this.bit + count > this.bytes.length * 8) this.fail('Incomplete DEFLATE block.', 'short-block', this.bit);
    let value = 0;
    for (let i = 0; i < count; i++, this.bit++) {
      value |= ((this.bytes[Math.floor(this.bit / 8)] >> (this.bit % 8)) & 1) << i;
    }
    return value;
  }
}

// Canonical Huffman codes arrive most-significant bit first within the bit stream.
// The leading 1 in the lookup key keeps codes of different lengths distinct.
function huffman(lengths: number[], reader?: BitReader, alphabet = 'literal') {
  const counts = Array<number>(16).fill(0);
  for (const width of lengths) if (width) counts[width]++;
  const next = [0];
  let available = 1;
  const maximum = Math.max(...lengths);
  for (let width = 1; width <= maximum; width++) {
    available = available * 2 - counts[width];
    next[width] = (next[width - 1] + counts[width - 1]) * 2;
  }
  const single = maximum === 1 && alphabet !== 'code length';
  const empty = maximum === 0 && alphabet === 'distance';
  if (available < 0 || (available > 0 && !single && !empty)) reader?.fail(`Invalid ${alphabet} Huffman tree.`);
  const symbols = new Map<number, number>();
  lengths.forEach((width, symbol) => {
    if (width) symbols.set((1 << width) + next[width]++, symbol);
  });
  return (bits: BitReader): number => {
    let key = 1;
    for (let width = 1; width <= maximum; width++) {
      key = key * 2 + bits.read(1);
      const symbol = symbols.get(key);
      if (symbol !== undefined) return symbol;
    }
    return bits.fail(`Invalid ${alphabet} code.`);
  };
}

const fixedTrees = [
  huffman(Array(288).fill(8).fill(9, 144, 256).fill(7, 256, 280)),
  huffman(Array(32).fill(5)),
];
const lengthOrder = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

function dynamicTrees(bits: BitReader) {
  const literals = bits.read(5) + 257;
  if (literals > 286) bits.fail('HLIT exceeds 286 literal/length symbols.');
  const distances = bits.read(5) + 1;
  const count = bits.read(4) + 4;
  const widths = Array(19).fill(0);
  for (let i = 0; i < count; i++) widths[lengthOrder[i]] = bits.read(3);
  const decode = huffman(widths, bits, 'code length');
  const lengths: number[] = [];
  while (lengths.length < literals + distances) {
    const code = decode(bits);
    if (code < 16) {
      lengths.push(code);
      continue;
    }
    if (code === 16 && !lengths.length) bits.fail('Code length repeat has no predecessor.');
    const repeat = code === 18 ? 11 + bits.read(7) : 3 + bits.read(code === 16 ? 2 : 3);
    if (lengths.length + repeat > literals + distances) bits.fail('Code length repeat exceeds the alphabet.');
    const width = code === 16 ? lengths[lengths.length - 1] : 0;
    for (let i = 0; i < repeat; i++) lengths.push(width);
  }
  if (!lengths[256]) bits.fail('Literal tree has no end-of-block symbol.');
  return [huffman(lengths.slice(0, literals), bits), huffman(lengths.slice(literals), bits, 'distance')];
}

const blockNames = ['Stored', 'Fixed Huffman', 'Dynamic Huffman'];
export interface Block {
  startBit: number;
  endBit: number;
  kind: string;
  final: boolean;
}
const lengthBase = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43,
  51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];

function inspectPayload(bytes: Uint8Array, start: number, limits: { crcBytes: number; symbols: number; blocks: number }) {
  const bits = new BitReader(bytes, start * 8);
  const history = new Uint8Array(32768);
  const counts = [0, 0, 0];
  const blocks: Block[] = [];
  let crc = -1;
  let size = 0;
  function emit(byte: number) {
    history[size++ & 32767] = byte;
    crc = updateCrc(crc, byte);
  }
  let final: number;
  do {
    const blockStart = bits.bit;
    if (--limits.blocks < 0) bits.fail('Block inspection limit reached.', 'inspection-limit', blockStart);
    final = bits.read(1);
    const type = bits.read(2);
    if (type === 3) bits.fail('Reserved DEFLATE block type.', 'block-type', blockStart);
    counts[type]++;
    // Adjacent blocks may share a byte. Preserve bit offsets for the lens.
    const block = { startBit: blockStart, endBit: bits.bit, kind: blockNames[type], final: Boolean(final) };
    if (blocks.length < 12) blocks.push(block);
    if (type === 0) {
      bits.bit = Math.ceil(bits.bit / 8) * 8;
      const length = bits.read(16);
      if ((length ^ bits.read(16)) !== 0xffff) bits.fail('Stored LEN and NLEN are not complements.', 'stored-length');
      const offset = bits.bit / 8;
      if (offset + length > bytes.length) bits.fail('Stored block extends past EOF.', 'short-block', bytes.length * 8);
      if (size + length <= limits.crcBytes) {
        for (let i = offset; i < offset + length; i++) emit(bytes[i]);
      } else size += length;
      bits.bit += length * 8;
      block.endBit = bits.bit - 1;
      continue;
    }
    const [literal, distance] = type === 1 ? fixedTrees : dynamicTrees(bits);
    while (true) {
      if (--limits.symbols < 0) bits.fail('Huffman symbol inspection limit reached.', 'inspection-limit');
      const code = literal(bits);
      if (code === 256) break;
      if (code < 256) {
        if (size < limits.crcBytes) emit(code);
        else size++;
        continue;
      }
      if (code > 285) bits.fail('Reserved length symbol.');
      const extra = code === 285 ? 0 : Math.max(0, Math.floor((code - 261) / 4));
      const length = lengthBase[code - 257] + bits.read(extra);
      const symbol = distance(bits);
      if (symbol > 29) bits.fail('Reserved distance symbol.');
      const shift = Math.max(0, (symbol >> 1) - 1);
      const base = symbol < 2 ? symbol : (2 + (symbol & 1)) << shift;
      const back = 1 + base + bits.read(shift);
      if (back > size) bits.fail('Match reaches before the member output.');
      if (size + length <= limits.crcBytes) {
        for (let i = 0; i < length; i++) emit(history[(size - back) & 32767]);
      } else size += length;
    }
    block.endBit = bits.bit - 1;
  } while (!final);
  const verified = size <= limits.crcBytes;
  limits.crcBytes = Math.max(0, limits.crcBytes - size);
  return { end: Math.ceil(bits.bit / 8), size, crc: verified ? ~crc >>> 0 : undefined, counts, blocks };
}

export interface Member {
  start: number;
  regions: ByteRegion[];
  blocks: Block[];
  blockCount: number;
}

export function parse(bytes: Uint8Array): ParsedFile {
  const members: Member[] = [];
  const result: ParsedFile = {
    formatId: 'gzip', formatName: 'GZIP Stream', summary: 'Incomplete GZIP stream',
    regions: [], diagnostics: [], bloat: [], data: { members },
  };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const limits = { crcBytes: 8 * 1024 * 1024, symbols: 4_000_000, blocks: 8192 };
  let pos = 0;
  function report(code: string, message: string, start: number, end = start, severity: FormatDiagnostic['severity'] = 'error') {
    const bound = (n: number) => bytes.length ? Math.max(0, Math.min(n, bytes.length - 1)) : undefined;
    result.diagnostics.push({ code, message, start: bound(start), end: bound(end), severity });
  }
  function need(length: number, code: string, name: string) {
    if (length > bytes.length - pos) throw new ParseIssue(code, `Incomplete ${name} at byte ${pos}.`, pos);
  }
  const colors = { header: 2, metadata: 4, payload: 5, trailer: 7, padding: 8 } as const;
  function field(name: string, length: number, summary: string, category: keyof typeof colors = 'header', details: DecodedField[] = []) {
    const id = members.length <= 1 ? name : `${members.length}/${name}`;
    const region = { id, name, start: pos, end: pos + length - 1, category, colorIndex: colors[category], summary,
      fields: [{ key: name, value: summary, offset: pos, length }, ...details] };
    result.regions.push(region);
    members.at(-1)?.regions.push(region);
    result.bloat.push({ label: name, bytes: length, colorIndex: region.colorIndex, regionId: id });
    pos += length;
  }
  function extraFields() {
    need(2, 'xlen', 'XLEN');
    const size = view.getUint16(pos, true);
    field('XLEN', 2, String(size));
    need(size, 'extra', 'extra field');
    const end = pos + size;
    const details: DecodedField[] = [];
    for (let offset = pos; offset < end;) {
      if (end - offset < 4) {
        report('extra-header', 'Partial subfield header inside XLEN.', offset, end - 1);
        break;
      }
      const id = String.fromCharCode(bytes[offset], bytes[offset + 1]);
      const length = view.getUint16(offset + 2, true);
      if (offset + 4 + length > end) {
        report('extra-length', 'Subfield LEN extends beyond XLEN.', offset + 2, offset + 3);
        break;
      }
      if (details.length < 32) details.push({ key: id, value: `${length} data bytes`, offset, length: length + 4 });
      offset += 4 + length;
    }
    if (size) field('Extra data', size, `${size} bytes`, 'metadata', details);
  }
  function readMember() {
    const start = pos;
    const member: Member = { start, regions: [], blocks: [], blockCount: 0 };
    members.push(member);
    need(2, 'short-header', 'signature');
    if (!detect(bytes.subarray(pos))) throw new ParseIssue('signature', 'Invalid GZIP signature.', pos + Number(bytes[pos] === 31));
    field('Signature', 2, '1F 8B');
    need(1, 'short-header', 'compression method');
    const method = bytes[pos];
    field('Method', 1, method === 8 ? 'DEFLATE' : String(method));
    if (method !== 8) throw new ParseIssue('method', `Unsupported compression method ${method}.`, pos - 1);
    need(1, 'short-header', 'flags');
    const flags = bytes[pos];
    if (flags & 224) report('reserved-flags', 'Reserved FLG bits are set.', pos);
    field('Flags', 1, flagNames.filter((_, bit) => flags & (1 << bit)).join(' · ') || 'None', 'header',
      flagNames.map((key, bit) => ({ key, value: String((flags >> bit) & 1), offset: pos, length: 1 })));
    need(4, 'short-header', 'modification time');
    const time = view.getUint32(pos, true);
    field('Modified', 4, time ? new Date(time * 1000).toISOString() : 'Unspecified');
    need(1, 'short-header', 'extra flags');
    const xfl = bytes[pos];
    const levels: Record<number, string> = { 0: 'Unspecified', 2: 'Maximum compression', 4: 'Fastest compression' };
    field('Extra flags', 1, levels[xfl] ?? `XFL ${xfl}`);
    need(1, 'short-header', 'OS identifier');
    field('OS', 1, systems[bytes[pos]] ?? (bytes[pos] === 255 ? 'Unknown' : `Unassigned (${bytes[pos]})`));
    if (flags & 4) extraFields();
    for (const [mask, name] of [[8, 'Original name'], [16, 'Comment']] as const) {
      if (!(flags & mask)) continue;
      const end = bytes.indexOf(0, pos);
      if (end < 0) throw new ParseIssue('unterminated', `${name} lacks a NUL terminator.`, pos);
      const preview = String.fromCharCode(...bytes.subarray(pos, Math.min(end, pos + 128)));
      field(name, end - pos + 1, preview + (end - pos > 128 ? '…' : ''), 'metadata');
    }
    if (flags & 2) {
      need(2, 'fhcrc', 'header CRC16');
      let crc = -1;
      for (let i = start; i < pos; i++) crc = updateCrc(crc, bytes[i]);
      const expected = ~crc & 0xffff;
      const stored = view.getUint16(pos, true);
      if (stored !== expected) report('header-crc', `Header checksum should be ${hexOffset(expected)}.`, pos, pos + 1);
      field('Header CRC16', 2, hexOffset(stored), 'header', [{ key: 'Computed', value: hexOffset(expected) }]);
    }
    const payload = inspectPayload(bytes, pos, limits);
    member.blocks = payload.blocks;
    member.blockCount = payload.counts.reduce((sum, n) => sum + n, 0);
    const details = payload.counts.flatMap((count, i) => count ? [{ key: blockNames[i], value: `${count} block(s)` }] : []);
    const first = bytes[pos];
    field('DEFLATE payload', payload.end - pos, `${blockNames[(first >> 1) & 3]} first block`, 'payload', [
      { key: 'BFINAL', value: String(first & 1), offset: pos, length: 1 },
      { key: 'BTYPE', value: blockNames[(first >> 1) & 3], offset: pos, length: 1 },
      { key: 'Output', value: `${payload.size} bytes` }, ...details,
    ]);
    need(4, 'short-trailer', 'CRC32');
    const crc = view.getUint32(pos, true);
    let check = 'Unchecked (8 MiB CRC budget reached)';
    if (payload.crc !== undefined) {
      check = hexOffset(payload.crc, 8);
      if (crc !== payload.crc) report('data-crc', `Output CRC32 should be ${check}.`, pos, pos + 3);
    } else report('crc-limit', check, pos, pos + 3, 'info');
    field('CRC32', 4, hexOffset(crc, 8), 'trailer', [{ key: 'Computed', value: check }]);
    need(4, 'short-trailer', 'ISIZE');
    const size = view.getUint32(pos, true);
    if (size !== payload.size >>> 0) report('isize', `Decoded ${payload.size} bytes. ISIZE differs modulo 2³².`, pos, pos + 3);
    field('ISIZE', 4, `${size} bytes (mod 2³²)`, 'trailer', [{ key: 'Decoded bytes', value: String(payload.size) }]);
  }
  let complete = 0;
  try {
    do {
      if (complete && !detect(bytes.subarray(pos)) && !(bytes[pos] === 31 && pos + 1 === bytes.length)) {
        report('trailing-data', 'Bytes follow the last member.', pos, bytes.length - 1, 'warning');
        field('Trailing data', bytes.length - pos, 'After the final trailer', 'padding');
        break;
      }
      if (complete === 256) throw new ParseIssue('inspection-limit', 'Member inspection limit reached.', pos);
      readMember();
      complete++;
    } while (pos < bytes.length);
  } catch (issue) {
    if (!(issue instanceof ParseIssue)) throw issue;
    report(issue.code, issue.message, issue.offset, issue.offset, issue.code === 'inspection-limit' ? 'info' : 'error');
    if (pos < bytes.length) field('Unresolved bytes', bytes.length - pos, issue.message, 'padding');
  }
  result.summary = `${complete} complete GZIP member${complete === 1 ? '' : 's'} · ${bytes.length} bytes`;
  return result;
}
