import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

const block = 512;
const decoder = new TextDecoder();
const magic = [117, 115, 116, 97, 114];

export function detectTar(bytes: Uint8Array) {
  return magic.every((byte, i) => bytes[257 + i] === byte);
}

export function parseTar(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  let entries = 0;
  let pos = 0;
  let terminated = false;

  function warn(code: string, message: string, start: number, end: number) {
    diagnostics.push({ severity: 'warning', code, message, ...(bytes.length ? { start, end } : {}) });
  }

  function region(name: string, category: ByteRegion['category'], colorIndex: ByteRegion['colorIndex'],
    start: number, limit: number, fields?: DecodedField[]) {
    const end = Math.min(bytes.length, limit) - 1;
    if (end >= start) {
      regions.push({ id: 'tar-' + start, name, category, colorIndex, start, end, summary: name, fields });
    }
  }

  while (pos < bytes.length) {
    const header = bytes.subarray(pos, pos + block);
    if (header.length < block) {
      region('Partial header', 'header', 1, pos, bytes.length);
      warn('short-header', 'Incomplete 512-byte header block.', pos, bytes.length - 1);
      break;
    }
    if (header.every(byte => byte === 0)) {
      const next = pos + block;
      const second = bytes.subarray(next, next + block);
      terminated = second.length === block && second.every(byte => byte === 0);
      const tail = terminated ? next + block : next;
      region('End marker', 'trailer', 4, pos, tail);
      region('Trailing bytes', 'padding', 6, tail, bytes.length);
      const extra = bytes.subarray(tail).findIndex(byte => byte !== 0);
      if (extra >= 0) warn('trailing-data', 'Data follows the end marker.', tail + extra, bytes.length - 1);
      break;
    }
    const fields: DecodedField[] = [];
    function stringAt(offset: number, width: number) {
      const field = header.subarray(offset, offset + width);
      const nul = field.indexOf(0);
      return decoder.decode(nul < 0 ? field : field.subarray(0, nul));
    }
    function octal(key: string, offset: number, length: number) {
      const raw = String.fromCharCode(...header.subarray(offset, offset + length));
      const digits = /^ *([0-7]+)[\0 ]*$/.exec(raw)?.[1];
      const value = digits === undefined ? undefined : parseInt(digits, 8);
      if (value === undefined) warn('invalid-octal', 'Invalid octal ' + key, pos + offset, pos + offset + length - 1);
      fields.push({ key, value: value === undefined ? 'Invalid' : key === 'Mode' ? '0' + value.toString(8) : String(value),
        offset: pos + offset, length });
      return value;
    }
    const path = [stringAt(345, 155), stringAt(0, 100)].filter(Boolean).join('/');
    octal('Mode', 100, 8);
    const size = octal('Size', 124, 12);
    octal('Mtime', 136, 12);
    const stored = octal('Checksum', 148, 8);
    const sum = header.reduce((acc, byte, i) => acc + (i >= 148 && i < 156 ? 32 : byte), 0);
    if (stored !== undefined && stored !== sum) warn('checksum', 'Header checksum should be ' + sum, pos + 148, pos + 155);
    if (!detectTar(header)) warn('magic', 'Missing USTAR signature.', pos + 257, pos + 261);
    entries++;
    region(path || 'Unnamed entry', 'header', 1, pos, pos + block, fields);
    pos += block;
    if (size === undefined) {
      region('Unparsed remainder', 'payload', 8, pos, bytes.length);
      break;
    }
    const end = pos + size;
    const aligned = pos + Math.ceil(size / block) * block;
    region('File data', 'payload', 3, pos, end);
    region('Block padding', 'padding', 6, end, aligned);
    if (aligned > bytes.length) {
      warn('short-entry', end > bytes.length ? 'Truncated payload.' : 'Truncated block padding.',
        Math.min(pos, bytes.length - 1), bytes.length - 1);
      break;
    }
    pos = aligned;
  }
  if (!terminated) warn('missing-end', 'Expected two zero blocks at archive end.',
    Math.min(pos, Math.max(0, bytes.length - 1)), bytes.length - 1);
  return {
    formatId: 'tar', formatName: 'TAR Archive', summary: entries + ' archive entries',
    diagnostics, regions, bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
