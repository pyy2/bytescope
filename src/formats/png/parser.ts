import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

export const signature = [137, 80, 78, 71, 13, 10, 26, 10] as const;
const modes: Record<number, [string[], number[]]> = {
  0: [['Gray'], [1, 2, 4, 8, 16]],
  2: [['Red', 'Green', 'Blue'], [8, 16]],
  3: [['Index'], [1, 2, 4, 8]],
  4: [['Gray', 'Alpha'], [8, 16]],
  6: [['Red', 'Green', 'Blue', 'Alpha'], [8, 16]],
};
const layout: Record<string, [ByteRegion['colorIndex'], ByteRegion['category']]> = {
  IHDR: [1, 'header'], PLTE: [2, 'index'], IDAT: [5, 'payload'], IEND: [3, 'trailer'],
};
const trailerSignatures: [string, readonly number[]][] = [
  ['ZIP', [80, 75, 3, 4]], ['ZIP', [80, 75, 5, 6]], ['PDF', [37, 80, 68, 70, 45]],
  ['DOS MZ', [77, 90]], ['ELF', [127, 69, 76, 70]], ['PNG', signature],
];

export interface PngChunk {
  type: string;
  start: number;
  end: number;
  dataStart: number;
  dataLength: number;
  declaredLength: number;
  crcValid: boolean | null;
  width?: number;
  height?: number;
  bitDepth?: number;
  colorType?: number;
  text?: string;
}
export interface PngData {
  chunks: PngChunk[];
  width: number;
  height: number;
  channels: number;
  channelNames: string[];
  idatBytes: number;
}

export function detectPng(bytes: Uint8Array, _fileName?: string): boolean {
  return signature.every((value, i) => bytes[i] === value);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, i) => {
  let word = i;
  for (let bit = 0; bit < 8; bit++) word = (word >>> 1) ^ ((word & 1) ? 0xedb88320 : 0);
  return word;
});

export function crc32(bytes: Uint8Array, start: number, stop: number): number {
  let crc = 0xffffffff;
  for (let i = start; i < stop; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

type Report = (code: string, message: string, start: number, end: number, severity?: 'warning' | 'error') => void;
type Field = (key: string, value: string | number, offset: number, length: number) => void;

function readText(bytes: Uint8Array, chunk: PngChunk, field: Field, report: Report) {
  const data = bytes.subarray(chunk.dataStart, chunk.dataStart + chunk.dataLength);
  const base = chunk.dataStart;
  const malformed = (message: string) => report('MALFORMED_TEXT', message, chunk.start + 4, chunk.end);
  const keywordEnd = data.subarray(0, 80).indexOf(0);
  if (keywordEnd < 1) return malformed('Text requires a terminated keyword of 1–79 bytes.');
  const keyword = String.fromCharCode(...data.subarray(0, keywordEnd));
  field('Keyword', keyword, base, keywordEnd);
  if (/^ | $| {2}|[^\x20-\x7e\xa1-\xff]/.test(keyword)) malformed('Invalid PNG keyword characters or spacing.');
  let cursor = keywordEnd + 1;
  let compressed = false;
  // Bound display strings independently of the field's actual byte extent.
  function preview(start: number, end: number, unicode: boolean) {
    const part = data.subarray(start, Math.min(end, start + 512));
    const clipped = part.length < end - start;
    if (!unicode) return String.fromCharCode(...part) + (clipped ? '…' : '');
    try {
      // Stream mode leaves a partial final character pending when the preview is clipped.
      const value = new TextDecoder('utf-8', { fatal: true }).decode(part, { stream: clipped });
      return value + (clipped ? '…' : '');
    } catch {
      report('INVALID_UTF8', 'Malformed UTF-8 in iTXt.', base + start, base + start + part.length - 1);
      return new TextDecoder().decode(part) + (clipped ? '…' : '');
    }
  }
  if (chunk.type === 'iTXt') {
    if (cursor + 2 > data.length) return malformed('Missing iTXt compression fields.');
    const flag = data[cursor];
    const method = data[cursor + 1];
    field('Compression flag', flag, base + cursor, 1);
    field('Compression method', method, base + cursor + 1, 1);
    if (flag > 1 || method !== 0) {
      const offset = base + cursor + (flag > 1 ? 0 : 1);
      report('MALFORMED_TEXT', 'Invalid iTXt compression flag or method.', offset, offset);
      if (flag !== 0) return;
    }
    compressed = flag === 1;
    cursor += 2;
    for (const label of ['Language tag', 'Translated keyword']) {
      const end = data.indexOf(0, cursor);
      if (end < 0) return malformed(`Missing terminator for ${label}.`);
      field(label, preview(cursor, end, true) || '(empty)', base + cursor, end - cursor + 1);
      cursor = end + 1;
    }
  }
  const length = data.length - cursor;
  if (!compressed && data.indexOf(0, cursor) >= 0) malformed('Text contains an embedded null.');
  chunk.text = compressed ? `${length} compressed bytes` : preview(cursor, data.length, chunk.type === 'iTXt');
  if (length) field(compressed ? 'Compressed text' : 'Text', chunk.text, base + cursor, length);
  if (/author|email|location|software|creation time|adobe\.xmp/i.test(keyword)) {
    report('METADATA_LEAK', `The “${keyword}” keyword may identify the creator or source.`, base, base + keywordEnd - 1, 'warning');
  } else if (!compressed && /[\w.+-]+@[\w.-]+\.[a-z]{2,}|\/(?:Users|home)\/[^/\s]+/i.test(chunk.text)) {
    report('METADATA_LEAK', 'Text preview contains an email address or local account path.', base + cursor, base + data.length - 1, 'warning');
  }
}

function readHeader(bytes: Uint8Array, view: DataView, chunk: PngChunk, field: Field, report: Report) {
  const p = chunk.dataStart;
  if (chunk.declaredLength !== 13) report('IHDR_LENGTH', 'IHDR requires 13 data bytes.', chunk.start, chunk.start + 3);
  if (chunk.dataLength < 13) return;
  chunk.width = view.getUint32(p);
  chunk.height = view.getUint32(p + 4);
  chunk.bitDepth = bytes[p + 8];
  chunk.colorType = bytes[p + 9];
  for (const [i, key] of ['Width', 'Height'].entries()) {
    const value = i === 0 ? chunk.width : chunk.height;
    const offset = p + 4 * i;
    field(key, value, offset, 4);
    if (!value || value > 0x7fffffff) report('INVALID_DIMENSION', `${key} must be in 1…2³¹−1.`, offset, offset + 3);
  }
  const mode = modes[chunk.colorType];
  field('Bit depth', chunk.bitDepth, p + 8, 1);
  field('Color type', `${chunk.colorType} · ${mode?.[0].join(' / ') ?? 'unknown'}`, p + 9, 1);
  if (!mode) report('INVALID_COLOR_TYPE', 'Unknown PNG color type.', p + 9, p + 9);
  else if (!mode[1].includes(chunk.bitDepth)) report('INVALID_BIT_DEPTH', 'Depth is invalid for this color type.', p + 8, p + 9);
  for (const [i, key] of ['Compression', 'Filter', 'Interlace'].entries()) {
    const offset = p + 10 + i;
    const value = bytes[offset];
    const name = [['DEFLATE'], ['Adaptive'], ['None', 'Adam7']][i][value];
    field(key, `${value} · ${name ?? 'unknown'}`, offset, 1);
    if (!name) report('IHDR_METHOD', `Unknown ${key.toLowerCase()} method.`, offset, offset);
  }
}

export function parsePng(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: PngData = { chunks: [], width: 0, height: 0, channels: 0, channelNames: [], idatBytes: 0 };
  const report: Report = (code, message, start, end, severity = 'error') => {
    diagnostics.push({ code, message, start, end, severity });
  };
  const finish = (summary: string): ParsedFile => ({
    formatId: 'png', formatName: 'PNG Image', summary, regions, diagnostics, data,
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  });
  if (!detectPng(bytes)) {
    const mismatch = signature.findIndex((v, i) => bytes[i] !== v);
    const offset = Math.min(mismatch, bytes.length - 1);
    diagnostics.push({
      code: 'BAD_SIGNATURE', severity: 'error', message: 'Missing or invalid PNG signature.',
      ...(offset >= 0 ? { start: offset, end: offset } : {}),
    });
    return finish('Invalid PNG signature.');
  }
  regions.push({ id: 'signature', name: 'Signature', start: 0, end: 7, category: 'header', colorIndex: 1,
    summary: 'Eight-byte PNG signature.', fields: [{ key: 'Magic', value: '89 50 4E 47 0D 0A 1A 0A', offset: 0, length: 8 }] });
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seen = new Set<string>();
  let pos = 8;
  let ended = false;
  let previous = '';
  let cmf = 0;
  let header: PngChunk | undefined;
  while (pos < bytes.length) {
    // Retain a selectable remainder on chunk floods or an incomplete envelope.
    const limited = data.chunks.length >= 2048;
    if (limited || bytes.length - pos < 8) {
      const summary = limited ? 'Inspection stopped after 2,048 chunks.' : 'Incomplete chunk length or type.';
      report(limited ? 'CHUNK_LIMIT' : 'TRUNCATED_CHUNK', summary, pos, bytes.length - 1, limited ? 'warning' : 'error');
      regions.push({ id: 'remainder', name: 'Remainder', start: pos, end: bytes.length - 1, colorIndex: 8, category: 'payload', summary });
      if (limited) return finish('Partial PNG inspection · chunk limit reached.');
      break;
    }
    const length = view.getUint32(pos);
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    const p = pos + 8;
    const crcPos = p + length;
    const end = Math.min(bytes.length, crcPos + 4) - 1;
    const complete = crcPos + 4 <= bytes.length;
    const chunk: PngChunk = {
      type, start: pos, end, dataStart: p, declaredLength: length,
      dataLength: Math.min(length, bytes.length - p), crcValid: null,
    };
    const fields: DecodedField[] = [];
    const field: Field = (key, value, offset, size) => fields.push({ key, value: String(value), offset, length: size });
    const structure = (code: string, message: string) => report(code, message, pos + 4, pos + 7);
    field('Length', length, pos, 4);
    field('Type', type, pos + 4, 4);
    if (length > 0x7fffffff) report('CHUNK_LENGTH', 'Chunk length exceeds 2³¹−1.', pos, pos + 3);
    if (!/^[A-Za-z]{4}$/.test(type)) structure('INVALID_TYPE', 'Chunk type must contain four ASCII letters.');
    else {
      const flags = [bytes[pos + 4] & 32 ? 'ancillary' : 'critical', bytes[pos + 5] & 32 ? 'private' : 'public',
        bytes[pos + 7] & 32 ? 'safe to copy' : 'unsafe to copy'];
      field('Type flags', flags.join(' · '), pos + 4, 4);
      if (bytes[pos + 6] & 32) report('RESERVED_TYPE_BIT', 'Third type letter has its reserved bit set.', pos + 6, pos + 6, 'warning');
      if (!(bytes[pos + 4] & 32) && !Object.hasOwn(layout, type)) structure('UNKNOWN_CRITICAL', `Unknown critical chunk ${type}.`);
    }
    if (pos === 8 && type !== 'IHDR') structure('IHDR_ORDER', 'IHDR must be the first chunk.');
    if ((type === 'IHDR' || type === 'PLTE') && seen.has(type)) {
      structure('DUPLICATE_CHUNK', `Multiple ${type} chunks.`);
    }

    if (type === 'IHDR') {
      readHeader(bytes, view, chunk, field, report);
      if (!header) {
        header = chunk;
        data.width = chunk.width ?? 0;
        data.height = chunk.height ?? 0;
        data.channelNames = modes[chunk.colorType ?? -1]?.[0] ?? [];
        data.channels = data.channelNames.length;
      }
    } else if (type === 'PLTE') {
      if (seen.has('IDAT')) structure('PLTE_ORDER', 'PLTE follows image data.');
      if (header?.colorType === 0 || header?.colorType === 4) structure('PLTE_FORBIDDEN', 'Grayscale images cannot have a palette.');
      const max = header?.colorType === 3 ? Math.min(256, 2 ** (header.bitDepth ?? 8)) : 256;
      if (!length || length % 3 || length > max * 3) report('PLTE_LENGTH', 'Invalid RGB triplet count for this image.', pos, pos + 3);
      if (chunk.dataLength) field('Palette', `${Math.floor(chunk.dataLength / 3)} RGB entries`, p, chunk.dataLength);
    } else if (type === 'IDAT') {
      if (seen.has(type) && previous !== type) structure('IDAT_ORDER', 'IDAT chunks must be consecutive.');
      if (!seen.has(type) && header?.colorType === 3 && !seen.has('PLTE')) structure('MISSING_PLTE', 'Indexed pixels require a preceding palette.');
      if (chunk.dataLength) field('Image data', `Stream byte ${data.idatBytes} · ${chunk.dataLength} bytes`, p, chunk.dataLength);
      for (let i = 0; i < Math.min(chunk.dataLength, 2 - data.idatBytes); i++) {
        const value = bytes[p + i];
        if (data.idatBytes + i === 0) {
          cmf = value;
          field('zlib CMF', `Method ${value & 15} · window exponent ${(value >>> 4) + 8}`, p + i, 1);
          if ((cmf & 15) !== 8 || cmf >>> 4 > 7) report('ZLIB_HEADER', 'Invalid zlib method or window size.', p + i, p + i);
        } else {
          field('zlib FLG', `Level hint ${value >>> 6} · check bits ${value & 31}`, p + i, 1);
          if ((cmf * 256 + value) % 31 || (value & 32)) report('ZLIB_HEADER', 'Invalid zlib check bits or preset dictionary.', p + i, p + i);
        }
      }
      data.idatBytes += chunk.dataLength;
    } else if (type === 'tEXt' || type === 'iTXt') {
      readText(bytes, chunk, field, report);
    } else if (type === 'IEND' && length !== 0) {
      report('IEND_LENGTH', 'IEND must be empty.', pos, pos + 3);
    }

    if (complete) {
      const stored = view.getUint32(crcPos);
      const computed = crc32(bytes, pos + 4, crcPos);
      chunk.crcValid = stored === computed;
      const hex = (v: number) => v.toString(16).padStart(8, '0').toUpperCase();
      field('CRC32', `${hex(stored)} · ${chunk.crcValid ? 'verified' : 'expected ' + hex(computed)}`, crcPos, 4);
      if (!chunk.crcValid) report('CRC_MISMATCH', `${type} CRC32 mismatch. Expected ${hex(computed)}.`, crcPos, end);
    } else {
      report('TRUNCATED_CHUNK', `${type} needs ${crcPos + 4 - bytes.length} more bytes.`, pos, end);
    }
    const [colorIndex, category] = layout[type] ?? [6, 'metadata'];
    regions.push({ id: `chunk-${data.chunks.length}`, name: type, start: pos, end, colorIndex, category, fields,
      summary: `${type} · ${length} declared data bytes.` });
    data.chunks.push(chunk);
    seen.add(type);
    previous = type;
    pos = end + 1;
    ended = type === 'IEND' && complete;
    if (ended) break;
  }
  const last = regions[regions.length - 1].end;
  if (!header) report('MISSING_IHDR', 'PNG has no image header.', last, last);
  if (!seen.has('IDAT')) report('MISSING_IDAT', 'PNG has no image data.', last, last);
  else if (ended && data.idatBytes < 8) {
    const idat = data.chunks.find(c => c.type === 'IDAT')!;
    report('SHORT_IDAT', 'Image data cannot contain a complete zlib stream.', idat.start, idat.start + 3);
  }
  if (!ended) report('MISSING_IEND', 'PNG has no complete IEND chunk.', bytes.length - 1, bytes.length - 1, 'warning');
  if (ended && pos < bytes.length) {
    let marker = pos;
    while (bytes[marker] === 0) marker++;
    const match = trailerSignatures.find(([, magic]) => magic.every((v, i) => bytes[marker + i] === v));
    const size = bytes.length - pos;
    const summary = match
      ? `${size} bytes follow IEND. ${match[0]} signature at byte ${marker}.`
      : `${size} bytes follow IEND.`;
    regions.push({ id: 'tail', name: 'Trailing data', start: pos, end: bytes.length - 1, colorIndex: 8, category: 'trailer', summary });
    report(match ? 'TRAILING_POLYGLOT' : 'TRAILING_DATA', summary, pos, bytes.length - 1, 'warning');
  }
  return finish(`${data.width}×${data.height} PNG · ${data.channels} channels · ${data.chunks.length} chunks.`);
}
