import type { ByteRegion, DecodedField, ParsedFile } from '../../core/types';

export const detectPE = (bytes: Uint8Array) => bytes[0] === 0x4d && bytes[1] === 0x5a;
export const hex = (value: number) => '0x' + value.toString(16).toUpperCase();

export function parsePE(bytes: Uint8Array): ParsedFile {
  const size = bytes.length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const word = (at: number) => view.getUint16(at, true);
  const dword = (at: number) => view.getUint32(at, true);
  const result: ParsedFile = {
    formatId: 'pe', formatName: 'PE / Windows EXE', summary: 'Windows image headers',
    regions: [], diagnostics: [], bloat: [],
  };
  function issue(code: string, message: string, at: number) {
    const start = size ? Math.min(at, size - 1) : undefined;
    result.diagnostics.push({ code, message, severity: 'error', start, end: start });
    return result;
  }
  function region(id: string, name: string, start: number, length: number,
    colorIndex: ByteRegion['colorIndex'], category: ByteRegion['category'],
    summary: string, fields?: DecodedField[]) {
    if (!length || start >= size) return;
    result.regions.push({ id, name, start, end: Math.min(size, start + length) - 1,
      colorIndex, category, summary, fields });
  }
  function field(key: string, offset: number, length: number): DecodedField {
    return { key, offset, length, value: hex(length === 2 ? word(offset) : dword(offset)) };
  }
  region('dos', 'DOS header', 0, 60, 1, 'header', 'Legacy MZ executable header');
  if (!detectPE(bytes)) return issue('mz', 'Missing DOS MZ signature', 0);
  region('pointer', 'e_lfanew', 60, 4, 2, 'index', 'File offset of the PE signature',
    size >= 64 ? [field('e_lfanew', 60, 4)] : []);
  if (size < 64) return issue('dos-short', 'Incomplete DOS header', size);
  const pe = dword(60);
  if (pe < 64) return issue('pointer', 'PE pointer falls inside the DOS header', 60);
  region('stub', 'DOS stub', 64, pe - 64, 3, 'code', 'Legacy DOS program');
  if (pe + 4 > size) return issue('pointer', 'PE pointer exceeds available signature bytes', 60);
  region('signature', 'PE signature', pe, 4, 2, 'header', 'Portable Executable signature');
  if (dword(pe) !== 0x4550) return issue('signature', 'Invalid PE signature', pe);
  const coff = pe + 4;
  const opt = coff + 20;
  region('coff', 'COFF header', coff, 20, 4, 'header', 'Machine and section table dimensions',
    opt <= size ? [field('Machine', coff, 2), field('Sections', coff + 2, 2),
      field('Optional header size', coff + 16, 2)] : []);
  if (opt > size) return issue('coff-short', 'Incomplete COFF header', size);
  const count = word(coff + 2);
  const length = word(coff + 16);
  const table = opt + length;
  const fields: DecodedField[] = [];
  region('optional', 'Optional header', opt, length, 5, 'header', 'Image layout and entry point', fields);
  if (table > size || length < 2) return issue('optional-short', 'Incomplete optional header', coff + 16);
  const magic = word(opt);
  fields.push(field('Magic', opt, 2));
  if (magic !== 0x10b && magic !== 0x20b) return issue('magic', 'Unknown image layout', opt);
  if (length < (magic === 0x10b ? 96 : 112)) return issue('optional-short', 'Missing image fields', coff + 16);
  fields.push(field('Entry point RVA', opt + 16, 4), field('Section alignment', opt + 32, 4),
    field('File alignment', opt + 36, 4), field('Image size', opt + 56, 4));
  result.summary = (magic === 0x10b ? 'PE32' : 'PE32+') + ' image · ' + count + ' sections';
  if (count > 96) issue('section-count', 'Section count exceeds the Windows image limit', coff + 2);
  for (let i = 0; i < Math.min(count, 96); i++) {
    const at = table + i * 40;
    if (at + 40 > size) return issue('table-short', 'Incomplete section record', size);
    let name = '';
    for (let j = 0; j < 8 && bytes[at + j]; j++) name += String.fromCharCode(bytes[at + j]);
    name ||= 'Unnamed section';
    const raw = dword(at + 20);
    const span = dword(at + 16);
    region('record-' + i, name + ' record', at, 40, 6, 'index', 'Maps file bytes into image memory',
      [field('Virtual size', at + 8, 4), field('RVA', at + 12, 4),
        field('Raw size', at + 16, 4), field('Raw offset', at + 20, 4)]);
    if (span && raw < table + count * 40) {
      issue('raw-overlap', 'Section data overlaps image headers', at + 20);
      continue;
    }
    if (span && raw + span > size) issue('raw-short', name + ' extends beyond EOF', at + 20);
    const code = Boolean(dword(at + 36) & 0x20);
    region('section-' + i, name, raw, span, code ? 7 : 8, code ? 'code' : 'payload',
      'Mapped at RVA ' + hex(dword(at + 12)));
  }
  return result;
}
