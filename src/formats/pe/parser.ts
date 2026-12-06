import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

export const hex = (value: number | bigint) => '0x' + value.toString(16).toUpperCase();
const hasMZ = (bytes: Uint8Array) => bytes[0] === 0x4d && bytes[1] === 0x5a;
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

export function detectPE(bytes: Uint8Array, _fileName?: string): boolean {
  if (!hasMZ(bytes) || bytes.length < 64) return false;
  const view = viewOf(bytes);
  const pe = view.getUint32(60, true);
  return pe >= 64 && pe + 4 <= bytes.length && view.getUint32(pe, true) === 0x4550;
}

interface Section {
  name: string;
  record: string;
  payload: string;
  raw: number;
  rawSize: number;
  rva: number;
  virtualSize: number;
  permissions: string;
}

export interface PeData {
  sections: Section[];
  entryRva?: number;
  entryOffset?: number;
  entryRegion?: string;
}

const machines: Record<number, string> = { 0x14c: 'x86', 0x8664: 'x64', 0xaa64: 'ARM64', 0x1c4: 'ARMv7' };
const subsystems: Record<number, string> = { 1: 'Native', 2: 'Windows GUI', 3: 'Windows console', 10: 'EFI application' };
const directories = [
  'Exports', 'Imports', 'Resources', 'Exceptions', 'Certificates', 'Base relocations', 'Debug', 'Architecture',
  'Global pointer', 'TLS', 'Load configuration', 'Bound imports', 'Import address table', 'Delay imports', 'CLR', 'Reserved',
];
const overlaps = (a: number, sizeA: number, b: number, sizeB: number) =>
  sizeA > 0 && sizeB > 0 && a < b + sizeB && b < a + sizeA;

function flagsText(value: number, bits: [number, string][]) {
  const names = bits.filter(([mask]) => value & mask).map(([, name]) => name);
  return [hex(value), ...names].join(' · ');
}

export function parsePE(bytes: Uint8Array): ParsedFile {
  const size = bytes.length;
  const view = viewOf(bytes);
  const word = (at: number) => view.getUint16(at, true);
  const dword = (at: number) => view.getUint32(at, true);
  const data: PeData = { sections: [] };
  const result: ParsedFile = {
    formatId: 'pe', formatName: 'PE / Windows EXE', summary: 'Windows image headers',
    regions: [], diagnostics: [], bloat: [], data,
  };

  function issue(code: string, message: string, at: number, length = 1, severity: FormatDiagnostic['severity'] = 'error') {
    const start = size ? Math.min(at, size - 1) : undefined;
    const end = size ? Math.min(at + length, size) - 1 : undefined;
    result.diagnostics.push({ code, message, severity, start, end });
    return result;
  }
  function region(id: string, name: string, start: number, length: number, colorIndex: ByteRegion['colorIndex'],
    category: ByteRegion['category'], summary: string, fields?: DecodedField[]) {
    if (length > 0 && start < size) {
      result.regions.push({ id, name, start, end: Math.min(size, start + length) - 1, colorIndex, category, summary, fields });
    }
  }
  function field(key: string, offset: number, length: number, value?: string): DecodedField {
    if (value === undefined) {
      if (length === 8) value = hex(view.getBigUint64(offset, true));
      else value = hex(length === 2 ? word(offset) : dword(offset));
    }
    return { key, offset, length, value };
  }

  const dosFields: DecodedField[] = [];
  region('dos', 'DOS header', 0, 60, 1, 'header', 'Legacy DOS loader parameters', dosFields);
  if (!hasMZ(bytes)) return issue('mz', 'Missing DOS MZ signature', 0, 2);
  dosFields.push(field('Signature', 0, 2, 'MZ'));
  for (const [offset, key] of [[2, 'Bytes on last page'], [4, 'Page count'], [6, 'Relocations'],
    [8, 'Header paragraphs'], [20, 'Initial IP'], [22, 'Initial CS'], [24, 'Relocation table offset']] as const) {
    if (offset + 2 <= size) dosFields.push(field(key, offset, 2));
  }
  region('pointer', 'e_lfanew', 60, 4, 2, 'index', 'File offset of the PE signature',
    size >= 64 ? [field('e_lfanew', 60, 4)] : []);
  if (size < 64) return issue('dos-short', 'Incomplete DOS header', size);
  const pe = dword(60);
  if (pe < 64) return issue('pointer', 'PE pointer falls inside the DOS header', 60, 4);
  const stubFields: DecodedField[] = [];
  // Look for printable evidence in the first 256 stub bytes without scanning a huge DOS image.
  const previewEnd = Math.min(pe, size, 320);
  for (let pos = 64; pos < previewEnd;) {
    const start = pos;
    while (pos < previewEnd && bytes[pos] >= 32 && bytes[pos] <= 126) pos++;
    if (pos - start >= 8) {
      stubFields.push(field('Printable text', start, pos - start, String.fromCharCode(...bytes.subarray(start, pos))));
      break;
    }
    pos++;
  }
  region('stub', 'DOS stub', 64, pe - 64, 3, 'code', 'DOS program between the legacy header and the NT signature', stubFields);
  if (pe + 4 > size) return issue('pointer', 'PE pointer exceeds available signature bytes', 60, 4);
  region('signature', 'PE signature', pe, 4, 2, 'header', 'Four-byte NT image signature', [field('Signature', pe, 4)]);
  if (dword(pe) !== 0x4550) return issue('signature', 'Invalid PE signature', pe, 4);

  const coff = pe + 4;
  const opt = coff + 20;
  const coffFields: DecodedField[] = [];
  region('coff', 'COFF header', coff, 20, 4, 'header', 'Target CPU, timestamp and table dimensions', coffFields);
  if (opt > size) return issue('coff-short', 'Incomplete COFF header', size);
  const machine = machines[word(coff)] ?? hex(word(coff));
  const count = word(coff + 2);
  const table = opt + word(coff + 16);
  const timestamp = dword(coff + 4);
  const characteristics = word(coff + 18);
  const kind = characteristics & 0x2000 ? 'DLL' : 'image';
  const timeText = timestamp && timestamp !== 0xffffffff ? new Date(timestamp * 1000).toISOString() : hex(timestamp);
  coffFields.push(
    field('Machine', coff, 2, machine), field('Sections', coff + 2, 2, String(count)),
    field('TimeDateStamp', coff + 4, 4, timeText),
    field('Symbol table offset', coff + 8, 4), field('Symbol count', coff + 12, 4),
    field('Optional header size', coff + 16, 2),
    field('Characteristics', coff + 18, 2, flagsText(characteristics, [
      [1, 'Relocations stripped'], [2, 'Executable'], [0x20, 'Large-address-aware'], [0x2000, 'DLL'],
    ])),
  );
  const fields: DecodedField[] = [];
  region('optional', 'Optional header', opt, table - opt, 5, 'header', 'Loader configuration and data directories', fields);
  if (table > size || table < opt + 2) return issue('optional-short', 'Incomplete optional header', coff + 16, 2);
  const magic = word(opt);
  fields.push(field('Magic', opt, 2));
  const wide = magic === 0x20b;
  if (!wide && magic !== 0x10b) return issue('magic', 'Unknown optional header magic', opt, 2);
  const dir = opt + (wide ? 112 : 96);
  if (table < dir) return issue('optional-short', 'Missing Windows image fields', coff + 16, 2);
  const step = wide ? 8 : 4;
  const entry = dword(opt + 16);
  const sectionAlign = dword(opt + 32);
  const fileAlign = dword(opt + 36);
  const headers = dword(opt + 60);
  const imageSize = dword(opt + 56);
  data.entryRva = entry;
  result.summary = `${wide ? 'PE32+' : 'PE32'} · ${machine} ${kind} · ${count} sections`;
  fields.push(
    field('Entry point RVA', opt + 16, 4), field('Code size', opt + 4, 4), field('Initialized data size', opt + 8, 4),
    field('Uninitialized data size', opt + 12, 4), field('Base of code', opt + 20, 4),
  );
  if (!wide) fields.push(field('Base of data', opt + 24, 4));
  fields.push(
    field('Image base', opt + (wide ? 24 : 28), step), field('Section alignment', opt + 32, 4),
    field('File alignment', opt + 36, 4), field('Image size', opt + 56, 4), field('Header size', opt + 60, 4),
    field('Checksum', opt + 64, 4), field('Subsystem', opt + 68, 2, subsystems[word(opt + 68)]),
    field('DLL characteristics', opt + 70, 2, flagsText(word(opt + 70), [
      [0x20, 'High-entropy VA'], [0x40, 'Dynamic base'], [0x100, 'NX compatible'], [0x4000, 'Control flow guard'],
    ])),
    field('Stack reserve', opt + 72, step),
    field('Stack commit', opt + 72 + step, step), field('Heap reserve', opt + 72 + 2 * step, step),
    field('Heap commit', opt + 72 + 3 * step, step), field('Directory count', dir - 4, 4),
  );
  if (!fileAlign || (fileAlign & (fileAlign - 1)) || fileAlign > 65536 || (fileAlign < 512 && sectionAlign !== fileAlign)) {
    issue('file-alignment', 'Invalid file alignment', opt + 36, 4);
  }
  if (!sectionAlign || sectionAlign < fileAlign || (sectionAlign < 4096 && sectionAlign !== fileAlign)) {
    issue('section-alignment', 'Section alignment is incompatible with file alignment', opt + 32, 4);
  }
  if (imageSize < headers || (sectionAlign && imageSize % sectionAlign)) {
    issue('image-size', 'SizeOfImage must include the headers and be a multiple of section alignment', opt + 56, 4);
  }
  const tableEnd = table + count * 40;
  if (headers < tableEnd || headers > size || (fileAlign && headers % fileAlign)) {
    issue('header-size', 'SizeOfHeaders must cover the section table and fit the aligned file headers', opt + 60, 4);
  }
  const directoryCount = dword(dir - 4);
  const capacity = Math.floor((table - dir) / 8);
  if (directoryCount > capacity) issue('directory-count', 'Data directories exceed the optional header', dir - 4, 4);
  for (let i = 0; i < Math.min(directoryCount, capacity, directories.length); i++) {
    const at = dir + 8 * i;
    if (dword(at) || dword(at + 4)) {
      fields.push(field(directories[i] + (i === 4 ? ' file offset' : ' RVA'), at, 4), field(directories[i] + ' size', at + 4, 4));
      if (i === 4 && (dword(at) % 8 || dword(at) + dword(at + 4) > size)) {
        issue('certificate-range', 'Certificate table requires an aligned file range within EOF', at, 8);
      }
    }
  }
  if (!count || count > 96) issue('section-count', 'Expected 1 to 96 image sections', coff + 2, 2);
  region('header-pad', 'Header padding', tableEnd, headers - tableEnd, 8, 'padding', 'Alignment space before section data');
  for (let i = 0; i < Math.min(count, 96); i++) {
    const at = table + i * 40;
    if (at + 40 > size) return issue('table-short', 'Incomplete section record', at, 40);
    let name = '';
    for (let j = 0; j < 8 && bytes[at + j]; j++) name += String.fromCharCode(bytes[at + j]);
    name ||= '(unnamed)';
    const virtualSize = dword(at + 8);
    const rva = dword(at + 12);
    const rawSize = dword(at + 16);
    const raw = dword(at + 20);
    const flags = dword(at + 36);
    const permissions = [
      flags & 0x40000000 ? 'R' : '–',
      flags & 0x80000000 ? 'W' : '–',
      flags & 0x20000000 ? 'X' : '–',
    ].join('');
    const record = 'record-' + i;
    const payload = 'section-' + i;
    region(record, name + ' record', at, 40, 6, 'index', 'Maps a file range into the image', [
      field('Name', at, 8, name), field('Virtual size', at + 8, 4), field('RVA', at + 12, 4),
      field('Raw size', at + 16, 4), field('Raw offset', at + 20, 4),
      field('Characteristics', at + 36, 4, hex(flags) + ' · ' + permissions),
    ]);
    const memorySize = virtualSize || rawSize;
    if (sectionAlign && rva % sectionAlign) issue('rva-alignment', name + ' RVA is misaligned', at + 12, 4);
    if (rawSize && fileAlign && (raw % fileAlign || rawSize % fileAlign)) {
      issue('raw-alignment', name + ' has a misaligned file range', at + 16, 8);
    }
    if (rva + memorySize > imageSize) issue('image-range', name + ' extends beyond SizeOfImage', at + 12, 4);
    if (data.sections.some(s => overlaps(s.rva, s.virtualSize || s.rawSize, rva, memorySize))) {
      issue('virtual-overlap', name + ' shares virtual addresses with another section', at + 12, 4);
    }
    if (data.sections.some(s => overlaps(s.raw, s.rawSize, raw, rawSize))) {
      issue('section-overlap', name + ' shares file bytes with another section', at + 20, 4);
    }
    if (permissions.endsWith('WX')) issue('writable-code', name + ' permits both writes and execution', at + 36, 4, 'warning');
    data.sections.push({ name, record, payload, raw, rawSize, rva, virtualSize, permissions });
    if (rawSize && raw < Math.max(headers, tableEnd)) {
      issue('raw-overlap', name + ' overlaps image headers', at + 20, 4);
      continue;
    }
    if (rawSize && raw + rawSize > size) issue('raw-short', name + ' extends beyond EOF', at + 20, 4);
    region(payload, name, raw, rawSize, flags & 0x20 ? 7 : 3, flags & 0x20 ? 'code' : 'payload',
      `RVA ${hex(rva)} · ${permissions} · ${Math.max(0, virtualSize - rawSize)} zero-fill bytes`);
  }
  function resolve(rva: number, length: number) {
    if (count > 96 || length === 0) return;
    const owners = data.sections.filter(s => overlaps(s.rva, s.virtualSize || s.rawSize, rva, length));
    if (owners.length !== 1) return;
    const section = owners[0];
    const delta = rva - section.rva;
    const offset = section.raw + delta;
    const backed = Math.min(section.rawSize, section.virtualSize || section.rawSize);
    if (delta >= 0 && delta + length <= backed && section.raw >= Math.max(headers, tableEnd) && offset + length <= size) {
      return { section, offset };
    }
  }
  if (entry && count <= 96) {
    const mapping = resolve(entry, 1);
    if (!mapping) {
      issue('entry-mapping', 'Entry point does not resolve to a unique file-backed section byte', opt + 16, 4, 'warning');
    } else {
      data.entryOffset = mapping.offset;
      data.entryRegion = mapping.section.payload;
      if (!mapping.section.permissions.endsWith('X')) {
        issue('entry-permission', 'Entry section lacks execute permission', opt + 16, 4, 'warning');
      }
    }
  }
  if (Math.min(directoryCount, capacity) > 2 && count <= 96) {
    const rva = dword(dir + 16);
    const length = dword(dir + 20);
    const mapping = resolve(rva, length);
    if ((rva || length) && (!mapping || length < 16)) {
      issue('resource-range', 'Resource directory does not fit in a file-backed section', dir + 16, 8, 'warning');
    } else if (mapping) {
      const root = mapping.offset;
      const named = word(root + 12);
      const ids = word(root + 14);
      const payload = result.regions.find(r => r.id === mapping.section.payload)!;
      payload.fields = [field('Named resource types', root + 12, 2), field('Numeric resource types', root + 14, 2)];
      if (16 + (named + ids) * 8 > length) {
        issue('resource-count', 'Root entries exceed the resource directory size', root + 12, 4);
      } else {
        for (let i = named; i < Math.min(named + ids, named + 16); i++) {
          const at = root + 16 + i * 8;
          const id = dword(at);
          payload.fields.push(field('Resource type #' + (i + 1), at, 4, id === 10 ? '10 · RT_RCDATA' : hex(id)));
        }
      }
    }
  }
  // Count each physical byte once even when corrupted records claim the same data.
  let covered = 0;
  for (const r of [...result.regions].sort((a, b) => a.start - b.start)) {
    const span = r.end + 1 - Math.max(covered, r.start);
    if (span > 0) result.bloat.push({ label: r.name, bytes: span, regionId: r.id, colorIndex: r.colorIndex });
    covered = Math.max(covered, r.end + 1);
  }
  return result;
}
