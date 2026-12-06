import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

const HEADER_SIZE = 48;
const knownTags = [
  'cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post',
  'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT',
  'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea',
  'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH',
  'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar',
  'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar',
  'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop',
  'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill',
];

const headerLayout = [
  ['signature', 0, 4], ['flavor', 4, 4], ['length', 8, 4],
  ['numTables', 12, 2], ['reserved', 14, 2], ['totalSfntSize', 16, 4],
  ['totalCompressedSize', 20, 4], ['majorVersion', 24, 2], ['minorVersion', 26, 2],
  ['metaOffset', 28, 4], ['metaLength', 32, 4], ['metaOrigLength', 36, 4],
  ['privOffset', 40, 4], ['privLength', 44, 4],
] as const;

interface EncodedLength {
  value: number;
  offset: number;
  length: number;
}

export interface Woff2Table {
  regionId: string;
  offset: number;
  tag: string;
  tagIndex: number;
  version: number;
  original: EncodedLength;
  transformed?: EncodedLength;
}

export interface Woff2Data {
  tables: Woff2Table[];
  compression?: { input: number; compressed: number };
}

export function detectWoff2(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[0] === 0x77 && bytes[1] === 0x4f && bytes[2] === 0x46 && bytes[3] === 0x32;
}

function tagAt(bytes: Uint8Array, pos: number): string {
  return String.fromCharCode(bytes[pos], bytes[pos + 1], bytes[pos + 2], bytes[pos + 3]);
}

type Report = (code: string, message: string, offset: number, length?: number) => void;

// Both directories are sequential. Stop at the first ambiguous field so a
// malformed integer cannot move the start of the compressed block.
class DirectoryReader {
  pos = HEADER_SIZE;

  constructor(readonly bytes: Uint8Array, readonly report: Report) {}

  take(size: number): number | undefined {
    const start = this.pos;
    if (start + size > this.bytes.length) {
      this.report('TRUNCATED_DIRECTORY', 'A font directory field ends beyond the available bytes.', start, size);
      this.pos = this.bytes.length;
      return undefined;
    }
    this.pos += size;
    return start;
  }

  base128(): EncodedLength | undefined {
    const offset = this.pos;
    let value = 0;
    for (let length = 1; length <= 5; length++) {
      const pos = this.take(1);
      if (pos === undefined) return;
      const byte = this.bytes[pos];
      if (length === 1 && byte === 0x80) {
        this.report('BASE128_LEADING_ZERO', 'UIntBase128 has a leading zero group.', pos);
        return;
      }
      value = value * 128 + (byte & 0x7f);
      if (value > 0xffffffff) {
        this.report('BASE128_OVERFLOW', 'UIntBase128 exceeds the unsigned 32-bit range.', offset, length);
        return;
      }
      if (byte < 128) return { value, offset, length };
    }
    this.report('BASE128_TOO_LONG', 'UIntBase128 continues past its fifth byte.', offset, 5);
  }

  uint255(): number | undefined {
    const pos = this.take(1);
    if (pos === undefined) return;
    const code = this.bytes[pos];
    if (code < 253) return code;
    const extra = this.take(code === 253 ? 2 : 1);
    if (extra === undefined) return;
    if (code === 253) return this.bytes[extra] * 256 + this.bytes[extra + 1];
    return this.bytes[extra] + (code === 255 ? 253 : 506);
  }
}

function readTable(reader: DirectoryReader, index: number): Woff2Table | undefined {
  const offset = reader.take(1);
  if (offset === undefined) return;
  const flag = reader.bytes[offset];
  const tagIndex = flag & 63;
  const version = flag >>> 6;
  let tag = knownTags[tagIndex];
  if (tagIndex === 63) {
    const start = reader.take(4);
    if (start === undefined) return;
    tag = tagAt(reader.bytes, start);
  }
  const outlines = tag === 'glyf' || tag === 'loca';
  const hasTransform = version !== (outlines ? 3 : 0);
  if (hasTransform && !(outlines && version === 0) && !(tag === 'hmtx' && version === 1)) {
    reader.report('UNKNOWN_TRANSFORM', `Unknown transform version ${version} for ${tag}.`, offset);
    return;
  }
  const original = reader.base128();
  if (!original) return;
  const table: Woff2Table = { regionId: `table-${index}`, offset, tag, tagIndex, version, original };
  if (hasTransform) {
    table.transformed = reader.base128();
    if (!table.transformed) return;
    if (tag === 'loca' && table.transformed.value !== 0) {
      reader.report('LOCA_LENGTH', 'Transformed loca must occupy zero stream bytes.',
        table.transformed.offset, table.transformed.length);
    }
  }
  return table;
}

function tableRegion(table: Woff2Table, end: number): ByteRegion {
  const { tag, offset, original, transformed } = table;
  const fields: DecodedField[] = [
    { key: 'Tag index (bits 0–5)', value: String(table.tagIndex), offset, length: 1 },
    { key: 'Transform version (bits 6–7)', value: String(table.version), offset, length: 1 },
  ];
  if (table.tagIndex === 63) fields.push({ key: 'Explicit tag', value: tag, offset: offset + 1, length: 4 });
  fields.push({ key: 'origLength', ...original, value: String(original.value) });
  if (transformed) fields.push({ key: 'transformLength', ...transformed, value: String(transformed.value) });
  return {
    id: table.regionId, name: `${tag} directory entry`, start: offset, end, fields,
    category: 'index', colorIndex: 3,
    summary: `${(transformed ?? original).value} bytes in the decompressed table stream.`,
  };
}

function readCollection(reader: DirectoryReader, tableCount: number): number | undefined {
  if (reader.take(4) === undefined) return;
  const fontCount = reader.uint255();
  if (fontCount === undefined) return;
  for (let font = 0; font < fontCount; font++) {
    const count = reader.uint255();
    if (count === undefined || reader.take(4) === undefined) return;
    for (let i = 0; i < count; i++) {
      const start = reader.pos;
      const index = reader.uint255();
      if (index === undefined) return;
      if (index >= tableCount) {
        reader.report('BAD_TABLE_INDEX', `Font ${font + 1} refers to missing table ${index}.`, start, reader.pos - start);
        return;
      }
    }
  }
  return fontCount;
}

export function parseWoff2(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: Woff2Data = { tables: [] };
  const result: ParsedFile = {
    formatId: 'woff2', formatName: 'WOFF2 Web Font', summary: 'Incomplete WOFF2 header.',
    regions, diagnostics, data, bloat: [],
  };
  function add(region: ByteRegion) {
    regions.push(region);
    result.bloat.push({
      regionId: region.id, label: region.name,
      bytes: region.end - region.start + 1, colorIndex: region.colorIndex,
    });
  }
  const report: Report = (code, message, offset, length = 1) => {
    const bounds = bytes.length ? {
      start: Math.min(offset, bytes.length - 1),
      end: Math.min(offset + length - 1, bytes.length - 1),
    } : {};
    diagnostics.push({ code, message, severity: 'error', ...bounds });
  };

  if (bytes.length) {
    const fields: DecodedField[] = [];
    for (const [key, offset, length] of headerLayout) {
      if (offset + length > bytes.length) break;
      const num = length === 2 ? view.getUint16(offset) : view.getUint32(offset);
      let value = String(num);
      if (key === 'signature') value = tagAt(bytes, offset);
      if (key === 'flavor') value = num === 0x10000 ? 'TrueType (0x00010000)' : `0x${num.toString(16).padStart(8, '0')} (${tagAt(bytes, offset)})`;
      fields.push({ key, offset, length, value });
    }
    add({
      id: 'header', name: 'WOFF2 header', category: 'header', colorIndex: 1,
      start: 0, end: Math.min(bytes.length, HEADER_SIZE) - 1, fields,
      summary: 'Font flavor, directory count, block sizes and optional data pointers.',
    });
  }
  if (bytes.length < HEADER_SIZE) {
    report('TRUNCATED_HEADER', `WOFF2 needs a 48-byte header. Found ${bytes.length} bytes.`, 0, HEADER_SIZE);
    return result;
  }
  if (!detectWoff2(bytes)) {
    report('BAD_SIGNATURE', 'Expected the four-byte wOF2 signature.', 0, 4);
    result.summary = 'Invalid WOFF2 signature.';
    return result;
  }

  const count = view.getUint16(12);
  const size = view.getUint32(20);
  const collection = view.getUint32(4) === 0x74746366;
  if (view.getUint32(8) !== bytes.length) {
    report('FILE_LENGTH', `Header declares ${view.getUint32(8)} bytes. File contains ${bytes.length}.`, 8, 4);
  }
  if (!count) report('EMPTY_DIRECTORY', 'The font declares zero tables.', 12, 2);
  if (!size) report('EMPTY_STREAM', 'The compressed font stream is empty.', 20, 4);
  if (view.getUint16(14) !== 0) {
    diagnostics.push({ code: 'RESERVED_FIELD', severity: 'warning', message: 'Reserved header bits are set.', start: 14, end: 15 });
  }

  const reader = new DirectoryReader(bytes, report);
  const tags = new Set<string>();
  let input = 0;
  for (let i = 0; i < count; i++) {
    const table = readTable(reader, i);
    if (!table) {
      result.summary = `Read ${i} of ${count} directory entries.`;
      return result;
    }
    if (!collection && tags.has(table.tag)) {
      report('DUPLICATE_TAG', `The font has multiple ${table.tag} entries.`, table.offset);
    }
    tags.add(table.tag);
    input += (table.transformed ?? table.original).value;
    data.tables.push(table);
    add(tableRegion(table, reader.pos - 1));
  }
  if (collection) {
    const start = reader.pos;
    const fonts = readCollection(reader, count);
    if (fonts === undefined) {
      result.summary = 'Incomplete font collection directory.';
      return result;
    }
    add({
      id: 'collection', name: 'Collection directory', category: 'index', colorIndex: 4,
      start, end: reader.pos - 1, summary: `Table references for ${fonts} fonts.`,
    });
  }

  result.summary = `${count} font tables · ${input} bytes before Brotli · ${size} bytes compressed.`;
  data.compression = { input, compressed: size };
  const streamStart = reader.pos;
  let blockEnd = streamStart + size; // Exclusive, including for truncated blocks.
  if (blockEnd > bytes.length) report('TRUNCATED_STREAM', 'The declared Brotli stream extends beyond the file.', 20, 4);
  if (size && streamStart < bytes.length) {
    add({
      id: 'brotli', name: 'Brotli font stream', category: 'payload', colorIndex: 5,
      start: streamStart, end: Math.min(bytes.length, blockEnd) - 1,
      summary: `One compressed block for all ${count} directory entries.`,
    });
  }

  function addGap(start: number, end: number, allowPadding = true) {
    if (end <= start) return;
    const valid = allowPadding && end === Math.ceil(start / 4) * 4 && bytes.subarray(start, end).every(b => b === 0);
    if (!valid) report('EXTRANEOUS_DATA', 'Unexpected bytes outside the declared blocks.', start, end - start);
    add({
      id: `gap-${start}`, name: valid ? 'Alignment padding' : 'Unclaimed bytes',
      colorIndex: valid ? 8 : 7, category: valid ? 'padding' : 'trailer',
      start, end: end - 1, summary: valid ? 'Zero padding to a four-byte boundary.' : 'Bytes outside the declared blocks.',
    });
  }

  let endsWithPrivateData = false;
  for (const [id, offsetField, lengthField] of [['metadata', 28, 32], ['private', 40, 44]] as const) {
    const start = view.getUint32(offsetField);
    const length = view.getUint32(lengthField);
    if (id === 'metadata' && Boolean(start) !== Boolean(view.getUint32(36))) {
      report('METADATA_SIZE', 'Metadata offset and original size must both be present or both zero.', 36, 4);
    }
    if (Boolean(start) !== Boolean(length)) {
      report('BLOCK_FIELDS', `The ${id} offset and length must both be present or both zero.`, offsetField, 8);
      continue;
    }
    if (!length) continue;
    if (start < blockEnd) {
      report('OVERLAPPING_BLOCK', `The ${id} block points inside an earlier block.`, offsetField, 4);
      continue;
    }
    if (start % 4) report('BLOCK_ALIGNMENT', `The ${id} block is not four-byte aligned.`, offsetField, 4);
    if (start + length > bytes.length) report('BLOCK_BOUNDS', `The ${id} block extends beyond the file.`, offsetField, 8);
    addGap(blockEnd, Math.min(start, bytes.length));
    blockEnd = start + length;
    endsWithPrivateData = id === 'private';
    if (start < bytes.length) {
      add({
        id, name: id === 'metadata' ? 'Compressed XML metadata' : 'Private data',
        category: id === 'metadata' ? 'metadata' : 'payload', colorIndex: id === 'metadata' ? 2 : 6,
        start, end: Math.min(blockEnd, bytes.length) - 1,
        summary: id === 'metadata' ? `Declared XML size: ${view.getUint32(36)} bytes.` : 'Vendor-defined data block.',
      });
    }
  }
  addGap(blockEnd, bytes.length, !endsWithPrivateData);
  return result;
}
