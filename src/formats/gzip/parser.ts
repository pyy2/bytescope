import type { ByteRegion, ParsedFile } from '../../core/types';

export const detect = (bytes: Uint8Array) => bytes[0] === 31 && bytes[1] === 139;

const systems = ['FAT', 'Amiga', 'VMS', 'Unix', 'VM/CMS', 'Atari TOS', 'HPFS',
  'Macintosh', 'Z-System', 'CP/M', 'TOPS-20', 'NTFS', 'QDOS', 'Acorn RISCOS'];
const flags = ['FTEXT', 'FHCRC', 'FEXTRA', 'FNAME', 'FCOMMENT'];

function headerChecksum(bytes: Uint8Array, end: number) {
  let crc = -1;
  for (let i = 0; i < end; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return ~crc & 0xffff;
}

export function parse(bytes: Uint8Array): ParsedFile {
  const result: ParsedFile = {
    formatId: 'gzip', formatName: 'GZIP Stream', summary: 'GZIP member envelope',
    regions: [], diagnostics: [], bloat: [],
  };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  function error(code: string, message: string, offset: number) {
    const start = bytes.length ? Math.min(offset, bytes.length - 1) : undefined;
    result.diagnostics.push({ severity: 'error', code, message, start, end: start });
    return result;
  }
  function field(name: string, length: number, summary: string, category: ByteRegion['category'] = 'header') {
    if (!length) return;
    const colorIndex = { header: 2, payload: 5, trailer: 7, metadata: 4, padding: 1, index: 3, code: 6 }[category] as ByteRegion['colorIndex'];
    result.regions.push({
      id: name, name, start: pos, end: pos + length - 1, summary, category, colorIndex,
      fields: [{ key: name, value: summary, offset: pos, length }],
    });
    result.bloat.push({ label: name, bytes: length, colorIndex, regionId: name });
    pos += length;
  }
  if (bytes.length < 10) return error('short-header', 'Incomplete fixed header', bytes.length);
  if (!detect(bytes)) return error('signature', 'Invalid GZIP signature', bytes[0] === 31 ? 1 : 0);
  field('Signature', 2, '1F 8B');
  field('Method', 1, bytes[2] === 8 ? 'DEFLATE' : String(bytes[2]));
  if (bytes[2] !== 8) return error('method', 'Unsupported compression method', 2);
  const mask = bytes[3];
  field('Flags', 1, flags.filter((_, bit) => mask & (1 << bit)).join(' · ') || 'None');
  if (mask & 224) error('reserved-flags', 'Reserved flag bits are set', 3);
  const time = view.getUint32(4, true);
  field('Modified', 4, time ? new Date(time * 1000).toISOString() : 'Unspecified');
  field('Extra flags', 1, String(bytes[8]));
  field('OS', 1, systems[bytes[9]] ?? ('Unknown (' + bytes[9] + ')'));
  if (mask & 4) {
    if (pos + 2 > bytes.length) return error('xlen', 'Missing extra-field length', pos);
    const size = view.getUint16(pos, true);
    field('XLEN', 2, String(size));
    if (pos + size > bytes.length) return error('extra', 'Extra field extends beyond input', pos);
    field('Extra data', size, size + ' bytes', 'metadata');
  }
  for (const [bit, name] of [[8, 'Original name'], [16, 'Comment']] as const) {
    if (!(mask & bit)) continue;
    const end = bytes.indexOf(0, pos);
    if (end < 0) return error('unterminated', name + ' lacks a terminator', pos);
    const preview = String.fromCharCode(...bytes.subarray(pos, Math.min(end, pos + 128)));
    field(name, end - pos + 1, preview + (end - pos > 128 ? '…' : ''), 'metadata');
  }
  if (mask & 2) {
    if (pos + 2 > bytes.length) return error('fhcrc', 'Incomplete header checksum', pos);
    const stored = view.getUint16(pos, true);
    if (stored !== headerChecksum(bytes, pos)) error('header-crc', 'Header checksum mismatch', pos);
    field('Header CRC16', 2, stored.toString(16).padStart(4, '0'));
  }
  const payload = bytes.length - pos - 8;
  if (payload < 2) return error('short-member', 'Incomplete DEFLATE payload or trailer', bytes.length);
  const block = (bytes[pos] >> 1) & 3;
  if (block === 3) error('block-type', 'Reserved DEFLATE block type', pos);
  field('DEFLATE payload', payload, ['Stored', 'Fixed Huffman', 'Dynamic Huffman', 'Reserved'][block] + ' first block', 'payload');
  field('CRC32', 4, view.getUint32(pos, true).toString(16).padStart(8, '0'), 'trailer');
  field('ISIZE', 4, view.getUint32(pos, true) + ' bytes (mod 2³²)', 'trailer');
  return result;
}
