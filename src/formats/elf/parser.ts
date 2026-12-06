import type { ByteRegion, ParsedFile } from '../../core/types';

export function detectElf(bytes: Uint8Array) {
  return [0x7f, 0x45, 0x4c, 0x46].every((byte, i) => bytes[i] === byte);
}

const hex = (value: bigint | number) => '0x' + value.toString(16);

export function parseElf(bytes: Uint8Array): ParsedFile {
  const file: ParsedFile = {
    formatId: 'elf', formatName: 'ELF Executable', summary: 'ELF identification',
    regions: [], diagnostics: [], bloat: [],
  };
  function warn(code: string, message: string, offset: number) {
    const start = bytes.length ? Math.min(offset, bytes.length - 1) : undefined;
    file.diagnostics.push({ severity: 'warning', code, message, start, end: start });
  }
  const header: ByteRegion = {
    id: 'header', name: 'ELF header', start: 0, end: Math.min(63, bytes.length - 1),
    category: 'header', colorIndex: 1, summary: 'Executable identification and table directory',
  };
  if (bytes.length) file.regions.push(header);
  if (!detectElf(bytes) || bytes.length < 64 || bytes[4] !== 2 || ![1, 2].includes(bytes[5])) {
    warn('invalid-header', 'Expected a complete ELF64 header with a known byte order.',
      !detectElf(bytes) ? 0 : bytes[4] !== 2 ? 4 : ![1, 2].includes(bytes[5]) ? 5 : bytes.length);
    return file;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[5] === 1;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  const u64 = (at: number) => view.getBigUint64(at, little);
  const machine = ({ 62: 'x86-64', 183: 'AArch64', 243: 'RISC-V' } as Record<number, string>)[u16(18)] ?? hex(u16(18));
  file.summary = machine + ' · entry ' + hex(u64(24));
  header.fields = [
    { key: 'OS ABI', value: ({ 0: 'System V', 3: 'Linux' } as Record<number, string>)[bytes[7]] ?? hex(bytes[7]), offset: 7, length: 1 },
    { key: 'Machine', value: machine, offset: 18, length: 2 },
    { key: 'Entry point', value: hex(u64(24)), offset: 24, length: 8 },
  ];
  function table(offsetField: number, strideField: number, minimum: number) {
    const base = Number(u64(offsetField));
    const count = u16(strideField + 2);
    const stride = u16(strideField);
    if (!count) return [];
    if (base < 64 || stride < minimum || base > bytes.length) {
      warn('invalid-table', 'Header table has an invalid offset or entry size.', stride < minimum ? strideField : offsetField);
      return [];
    }
    const available = Math.floor((bytes.length - base) / stride);
    if (available < count) warn('short-table', 'Header table extends beyond EOF.', offsetField);
    if (count > 4096) warn('table-limit', 'Displaying the first 4096 entries.', strideField + 2);
    return Array.from({ length: Math.min(count, available, 4096) }, (_, i) => base + i * stride);
  }
  const programs = table(32, 54, 56);
  const sections = table(40, 58, 64);
  const names = sections[u16(62)];
  const namesStart = names !== undefined ? Number(u64(names + 24)) : 0;
  const namesEnd = names !== undefined && u32(names + 4) === 3
    ? Math.min(bytes.length, namesStart + Number(u64(names + 32))) : 0;
  function sectionName(index: number, at: number) {
    const start = namesStart + u32(at);
    let end = start;
    while (end < namesEnd && end - start < 256 && bytes[end]) end++;
    return end > start ? new TextDecoder().decode(bytes.subarray(start, end)) : 'Section ' + index;
  }

  function mapping(at: number, index: number, program: boolean) {
    const type = u32(program ? at : at + 4);
    const name = program ? (type === 1 ? 'PT_LOAD' : 'Program ' + hex(type)) : sectionName(index, at);
    const offsetField = at + (program ? 8 : 24);
    const offset = u64(offsetField);
    const size = u64(at + 32);
    const address = u64(at + 16);
    const memory = program ? u64(at + 40) : size;
    const id = (program ? 'ph-' : 'sh-') + index;
    const summary = hex(address) + ' VA · ' + memory + ' bytes in memory';
    const entry: ByteRegion = {
      id, name, summary, start: at, end: at + u16(program ? 54 : 58) - 1,
      category: 'index', colorIndex: program ? 3 : 5,
      fields: [
        { key: 'Virtual address', value: hex(address), offset: at + 16, length: 8 },
        { key: 'File offset', value: hex(offset), offset: offsetField, length: 8 },
        { key: 'Size', value: size.toString(), offset: at + 32, length: 8 },
      ],
    };
    file.regions.push(entry);
    if (program && type === 1 && memory < size) warn('load-size', 'PT_LOAD file size exceeds its memory size.', at + 40);
    if (!size || (!program && (type === 8 || type === 0))) return;
    if (offset + size > BigInt(bytes.length)) warn('range-outside-file', name + ' extends beyond EOF.', offsetField);
    if (offset >= BigInt(bytes.length)) return;
    file.regions.push({
      id: id + '-bytes', name: name + ' bytes', summary,
      start: Number(offset), end: Math.min(bytes.length, Number(offset + size)) - 1,
      category: name === '.text' ? 'code' : 'payload', colorIndex: program ? 2 : 6,
    });
  }
  programs.forEach((at, i) => mapping(at, i, true));
  sections.forEach((at, i) => mapping(at, i, false));
  return file;
}
