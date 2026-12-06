import type { ByteRegion, ColorIndex, DecodedField, ParsedFile } from '../../core/types';

const magic = [100, 101, 120, 10, 48, 51, 53, 0];
const tables = [
  ['String IDs', 4], ['Type IDs', 4], ['Proto IDs', 12],
  ['Field IDs', 8], ['Method IDs', 8], ['Class definitions', 32],
  ['Data', 1],
] as const;

export function detectDex(bytes: Uint8Array) {
  return magic.every((value, index) => bytes[index] === value);
}

export function parseDex(bytes: Uint8Array): ParsedFile {
  const result: ParsedFile = {
    formatId: 'dex', formatName: 'Android DEX', summary: 'Dalvik executable · version 035',
    regions: [], diagnostics: [], bloat: [],
  };
  const size = bytes.length;
  function error(code: string, message: string, start: number, end: number) {
    result.diagnostics.push({ severity: 'error', code, message,
      ...(size && { start, end: Math.min(end, size - 1) }) });
  }
  if (size < 112) {
    error('SHORT_HEADER', 'DEX 035 requires a 112-byte header.', 0, 111);
    return result;
  }
  if (!detectDex(bytes)) {
    error('BAD_MAGIC', 'Expected Android DEX version 035.', 0, 7);
    return result;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const little = view.getUint32(40, true) !== 0x78563412;
  const word = (offset: number) => view.getUint32(offset, little);
  const hex = (offset: number, length: number) =>
    Array.from(bytes.subarray(offset, offset + length), b => b.toString(16).padStart(2, '0')).join('');
  const fields: DecodedField[] = [
    { key: 'Magic', value: 'dex\\n035\\0', offset: 0, length: 8 },
    { key: 'Adler-32', value: hex(8, 4), offset: 8, length: 4 },
    { key: 'SHA-1', value: hex(12, 20), offset: 12, length: 20 },
  ];
  fields[1].value = word(8).toString(16).padStart(8, '0');
  const header = ['file_size', 'header_size', 'endian_tag', 'link_size', 'link_off', 'map_off'];
  for (const [name] of tables) header.push(name + ' size', name + ' offset');
  header.forEach((key, i) => {
    const offset = 32 + i * 4;
    fields.push({ key, value: String(word(offset)), offset, length: 4 });
  });
  result.regions.push({ id: 'header', name: 'DEX header', start: 0, end: 111,
    category: 'header', colorIndex: 1, summary: 'Integrity fields and section directory', fields });
  if (word(32) !== size) error('FILE_SIZE', 'Declared file length differs from input.', 32, 35);
  if (word(36) !== 112) error('HEADER_SIZE', 'Expected a 112-byte header.', 36, 39);
  if (word(40) !== 0x12345678) error('ENDIAN_TAG', 'Invalid endian tag.', 40, 43);
  let a = 1;
  let b = 0;
  for (let i = 12; i < size; i++) {
    a = (a + bytes[i]) % 65521;
    b = (b + a) % 65521;
  }
  if (word(8) !== b * 65536 + a) error('ADLER32', 'Adler-32 mismatch over bytes 12 through EOF.', 8, 11);
  tables.forEach(([name, width], i) => {
    const descriptor = 56 + i * 8;
    const count = word(descriptor);
    const start = word(descriptor + 4);
    if (!count && !start) return;
    const end = start + count * width - 1;
    if (!count || start < 112 || start % 4 || end >= Math.min(size, word(32))) {
      error('SECTION_RANGE', name + ' has an invalid size or offset.', descriptor, descriptor + 7);
      return;
    }
    if (result.regions.some(r => start <= r.end && end >= r.start)) {
      error('SECTION_OVERLAP', name + ' overlaps an earlier section.', descriptor, descriptor + 7);
      return;
    }
    const region: ByteRegion = { id: 'section-' + i, name, start, end,
      category: i === 6 ? 'payload' : 'index', colorIndex: (i + 2) as ColorIndex,
      summary: count + (i === 6 ? ' data bytes' : ' entries × ' + width + ' bytes') };
    result.regions.push(region);
  });
  result.bloat = result.regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1,
    colorIndex: r.colorIndex, regionId: r.id }));
  return result;
}
