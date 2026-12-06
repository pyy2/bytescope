import type { ByteRegion, DecodedField, ParsedFile } from '../../core/types';
import { computeAccountedStats } from '../../core/rangeIndex';

const magic = [0x7f, 0x45, 0x4c, 0x46];
export const hex = (n: bigint | number) => '0x' + n.toString(16);
const decoder = new TextDecoder();
const tableLimit = 4096;

export function detectElf(bytes: Uint8Array, _fileName?: string): boolean {
  return magic.every((byte, i) => bytes[i] === byte);
}

const machineNames = {
  3: 'i386', 8: 'MIPS', 21: 'PowerPC64', 22: 's390', 40: 'ARM', 62: 'x86-64', 183: 'AArch64', 243: 'RISC-V',
};
const programNames = {
  0: 'PT_NULL', 1: 'PT_LOAD', 2: 'PT_DYNAMIC', 3: 'PT_INTERP', 4: 'PT_NOTE',
  6: 'PT_PHDR', 7: 'PT_TLS', 0x6474e550: 'PT_GNU_EH_FRAME', 0x6474e551: 'PT_GNU_STACK', 0x6474e552: 'PT_GNU_RELRO',
};
const sectionNames = {
  0: 'NULL', 1: 'PROGBITS', 2: 'SYMTAB', 3: 'STRTAB', 4: 'RELA', 5: 'HASH', 6: 'DYNAMIC', 7: 'NOTE',
  8: 'NOBITS', 9: 'REL', 11: 'DYNSYM', 14: 'INIT_ARRAY', 15: 'FINI_ARRAY', 17: 'GROUP', 18: 'SYMTAB_SHNDX',
};
const named = (names: Record<number, string>, n: number) => names[n] ?? hex(n);
const field = (key: string, value: string | number | bigint, offset: number, length: number): DecodedField =>
  ({ key, value: String(value), offset, length });

export interface ElfMapping {
  record: ByteRegion;
  payload?: ByteRegion;
  address: bigint;
  memorySize: bigint;
  fileSize: bigint;
  offset: bigint;
  flags: string;
}

export interface ElfData {
  entry: bigint;
  entryOffset?: number;
  mappings: ElfMapping[];
}

export function parseElf(bytes: Uint8Array): ParsedFile {
  const file: ParsedFile = {
    formatId: 'elf', formatName: 'ELF Executable', summary: 'ELF identification',
    regions: [], diagnostics: [], bloat: [],
  };
  function report(code: string, message: string, start: number, length = 1, severity: 'error' | 'warning' | 'info' = 'warning') {
    const range = bytes.length ? { start, end: Math.min(bytes.length - 1, start + length - 1) } : {};
    file.diagnostics.push({ severity, code, message, ...range });
  }
  const header: ByteRegion = {
    id: 'header', name: 'ELF header', start: 0, end: Math.min(63, bytes.length - 1),
    category: 'header', colorIndex: 1, summary: 'Identification and table directory',
  };
  if (bytes.length) file.regions.push(header);
  if (!detectElf(bytes) || bytes.length < 64 || bytes[4] !== 2 || ![1, 2].includes(bytes[5])) {
    if (!detectElf(bytes)) report('bad-magic', 'Incomplete or incorrect ELF signature.', 0, 4, 'error');
    else if (bytes.length >= 5 && bytes[4] !== 2) report('unsupported-class', 'This lens requires the ELF64 class.', 4);
    else if (bytes.length >= 6 && ![1, 2].includes(bytes[5])) report('invalid-endian', 'Unknown ELF byte order.', 5);
    else report('short-header', 'Truncated ELF64 header (64 bytes required).', bytes.length - 1, 1, 'error');
    return file;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[5] === 1;
  const u16 = (at: number) => view.getUint16(at, little);
  const u32 = (at: number) => view.getUint32(at, little);
  const u64 = (at: number) => view.getBigUint64(at, little);
  const eof = BigInt(bytes.length);
  const type = u16(16);
  const machine = named(machineNames, u16(18));
  const abi = named({ 0: 'System V', 3: 'Linux', 6: 'Solaris', 9: 'FreeBSD', 12: 'OpenBSD' }, bytes[7]);
  const objectType = named({ 1: 'Relocatable', 2: 'Executable', 3: 'Shared object', 4: 'Core' }, type);
  const data: ElfData = { entry: u64(24), mappings: [] };
  file.data = data;
  file.summary = `ELF64 · ${machine} · ${objectType} · ${abi}`;
  header.fields = [
    field('Magic', '7F 45 4C 46', 0, 4), field('Class', 'ELF64', 4, 1),
    field('Byte order', little ? 'Little-endian' : 'Big-endian', 5, 1),
    field('Identification version', bytes[6], 6, 1), field('OS ABI', abi, 7, 1),
    field('ABI version', bytes[8], 8, 1), field('Object type', objectType, 16, 2),
    field('Machine', machine, 18, 2), field('Version', u32(20), 20, 4),
    field('Entry point', hex(data.entry), 24, 8), field('Program table', hex(u64(32)), 32, 8),
    field('Section table', hex(u64(40)), 40, 8), field('Processor flags', hex(u32(48)), 48, 4),
    field('Header size', u16(52), 52, 2), field('Program stride', u16(54), 54, 2),
    field('Program count', u16(56), 56, 2), field('Section stride', u16(58), 58, 2),
    field('Section count', u16(60), 60, 2), field('Section name table', u16(62), 62, 2),
  ];
  if (bytes[6] !== 1) report('ident-version', 'Unknown identification version.', 6);
  if (u32(20) !== 1) report('elf-version', 'Unknown ELF header version.', 20, 4);
  if (u16(52) !== 64) report('header-size', 'Unexpected ELF64 header size.', 52, 2);

  // Extended counts and string-table index live in section header zero.
  const shoff = u64(40);
  const hasZero = shoff >= 64n && u16(58) >= 64 && shoff + 64n <= eof;
  const zero = Number(shoff);
  const phnum = u16(56) === 0xffff ? (hasZero ? u32(zero + 44) : 0) : u16(56);
  const shnum = !u16(60) && hasZero ? u64(zero + 32) : BigInt(u16(60));
  const shstr = u16(62) === 0xffff && hasZero ? u32(zero + 40) : u16(62);
  if (shoff && !shnum) report('section-count', 'Cannot resolve section count from section zero.', 40, 8);
  if (u16(56) === 0xffff && !hasZero) report('program-count', 'Extended program count requires section zero.', 56, 2);

  function table(pointer: number, strideAt: number, minimum: number, count: bigint) {
    const base = u64(pointer);
    const stride = u16(strideAt);
    if (!count) return [];
    if (base < 64n || base > eof || stride < minimum) {
      if (stride < minimum) report('invalid-table', 'Entry stride is smaller than its ELF64 record.', strideAt, 2);
      else report('invalid-table', 'Table offset falls outside the table area.', pointer, 8);
      return [];
    }
    const available = Math.floor((bytes.length - Number(base)) / stride);
    if (count > available) report('short-table', 'Declared header table extends beyond EOF.', pointer, 8);
    if (count > tableLimit) report('table-limit', 'Showing the first 4096 table entries.', strideAt + 2, 2, 'info');
    return Array.from({ length: Math.min(available, Number(count), tableLimit) }, (_, i) => Number(base) + i * stride);
  }
  const programs = table(32, 54, 56, BigInt(phnum));
  const sections = table(40, 58, 64, shnum);
  // Linked string tables may lie beyond the display limit. Validate before narrowing to Number.
  function strings(index: number) {
    const at = shoff + BigInt(index * u16(58));
    if (!hasZero || !index || index >= shnum || at + 64n > eof || u32(Number(at) + 4) !== 3) return;
    const start = u64(Number(at) + 24);
    const end = start + u64(Number(at) + 32);
    if (start <= eof) return { start: Number(start), end: Number(end > eof ? eof : end) };
  }
  const names = strings(shstr);
  if (shstr && !names) report('section-names', 'Section-name index must reference a readable STRTAB.', 62, 2);
  function readName(pool: ReturnType<typeof strings>, at: number) {
    if (!pool || !u32(at)) return '';
    const start = pool.start + u32(at);
    const limit = Math.min(pool.end, start + 256);
    let end = start;
    while (end < limit && bytes[end]) end++;
    if (start >= pool.end || end === pool.end) {
      report('string-offset', 'Name lies outside its string table or lacks a terminator.', at, 4);
      return '';
    }
    return decoder.decode(bytes.subarray(start, end)) + (end === limit && end < pool.end && bytes[end] ? '…' : '');
  }
  function addMapping(record: ByteRegion, offset: bigint, size: bigint, address: bigint,
    memorySize: bigint, flags: string, offsetField: number, category: ByteRegion['category']) {
    const mapping: ElfMapping = { record, offset, address, fileSize: size, memorySize, flags };
    file.regions.push(record);
    if (size && offset + size > eof) report('range-outside-file', record.name + ' file range exceeds EOF.', offsetField, 8);
    if (size && offset < eof) {
      mapping.payload = {
        id: record.id + '-bytes', name: record.name + ' bytes', start: Number(offset),
        end: Number(offset + size > eof ? eof : offset + size) - 1, category,
        colorIndex: record.colorIndex, summary: record.summary,
      };
      file.regions.push(mapping.payload);
    }
    data.mappings.push(mapping);
    return mapping;
  }
  let entryInLoad = false;
  const loadRanges: ByteRegion[] = [];
  programs.forEach((at, i) => {
    const kind = u32(at);
    const load = kind === 1;
    const name = named(programNames, kind);
    const bits = u32(at + 4);
    const flags = [4, 2, 1].map((bit, j) => bits & bit ? 'RWX'[j] : '–').join('');
    const offset = u64(at + 8), address = u64(at + 16), size = u64(at + 32);
    const memory = u64(at + 40), align = u64(at + 48);
    const record: ByteRegion = {
      id: 'ph-' + i, name, start: at, end: at + u16(54) - 1, category: 'index', colorIndex: 3,
      summary: `${flags} · ${size} bytes on disk · ${memory} bytes in memory`,
      fields: [
        field('Type', name, at, 4), field('Permissions', flags + ' (' + hex(bits) + ')', at + 4, 4),
        field('File offset', hex(offset), at + 8, 8), field('Virtual address', hex(address), at + 16, 8),
        field('Physical address', hex(u64(at + 24)), at + 24, 8), field('File size', size, at + 32, 8),
        field('Memory size', memory, at + 40, 8), field('Alignment', hex(align), at + 48, 8),
      ],
    };
    const mapping = addMapping(record, offset, kind ? size : 0n, address, load ? memory : 0n, flags, at + 8, 'payload');
    if (!load) return;
    if (mapping.payload) loadRanges.push(mapping.payload);
    if (address + memory > (1n << 64n)) report('address-overflow', 'PT_LOAD extends past the ELF64 address space.', at + 40, 8);
    if (memory < size) report('load-size', 'PT_LOAD file size exceeds its memory size.', at + 40, 8);
    if ((bits & 3) === 3) report('writable-code', 'PT_LOAD grants both write and execute permission.', at + 4, 4);
    if (align > 1n && ((align & (align - 1n)) !== 0n || address % align !== offset % align))
      report('load-alignment', 'PT_LOAD requires power-of-two alignment and congruent file and virtual offsets.', at + 48, 8);
    const delta = data.entry - address;
    if (delta >= 0n && delta < memory) {
      entryInLoad = true;
      if (delta < size && offset + delta < eof) data.entryOffset = Number(offset + delta);
    }
  });
  if ((type === 2 || type === 3) && data.entry && !entryInLoad && programs.length === phnum)
    report('unmapped-entry', 'Entry address lies outside every PT_LOAD memory range.', 24, 8);

  let symbolBudget = 512;
  sections.forEach((at, i) => {
    const kind = u32(at + 4), bits = u64(at + 8), address = u64(at + 16);
    const offset = u64(at + 24), size = u64(at + 32), stride = u64(at + 56);
    const link = u32(at + 40);
    const name = readName(names, at) || ('Section ' + i + (kind ? '' : ' (NULL)'));
    const flagNames = [[1n, 'W'], [2n, 'A'], [4n, 'X'], [0x400n, 'T']] as const;
    const flags = flagNames.filter(([bit]) => bits & bit).map(([, letter]) => letter).join('');
    const symbolTable = kind === 2 || kind === 11;
    const record: ByteRegion = {
      id: 'sh-' + i, name, start: at, end: at + u16(58) - 1, category: 'index',
      colorIndex: bits & 4n ? 5 : symbolTable ? 7 : kind === 8 ? 8 : 6,
      summary: `${named(sectionNames, kind)} · ${size} bytes · ${flags || 'file only'}`,
      fields: [
        field('Name offset', u32(at), at, 4), field('Type', named(sectionNames, kind), at + 4, 4),
        field('Flags', hex(bits) + ' ' + flags, at + 8, 8), field('Virtual address', hex(address), at + 16, 8),
        field('File offset', hex(offset), at + 24, 8), field('Size', size, at + 32, 8),
        field('Link', link, at + 40, 4), field('Info', u32(at + 44), at + 44, 4),
        field('Alignment', u64(at + 48), at + 48, 8), field('Entry size', stride, at + 56, 8),
      ],
    };
    const memorySize = kind !== 0 && (bits & 2n) !== 0n && type !== 1 ? size : 0n;
    const mapping = addMapping(record, offset, !kind || kind === 8 ? 0n : size, address, memorySize,
      flags, at + 24, bits & 4n ? 'code' : symbolTable ? 'index' : 'payload');
    if (!symbolTable) return;
    const pool = strings(link);
    if (!pool) report('symbol-link', name + ' must link to a string table.', at + 40, 4);
    if (stride < 24n || size % stride !== 0n) {
      report('symbol-stride', name + ' has an invalid ELF64 symbol record size or partial record.', at + 56, 8);
      return;
    }
    const payload = mapping.payload;
    if (!payload) return;
    const count = BigInt(payload.end - payload.start + 1) / stride;
    if (count > symbolBudget) report('symbol-limit', 'Symbol preview limited to 512 records per file.', at + 32, 8, 'info');
    const preview = Math.min(Number(count), symbolBudget);
    symbolBudget -= preview;
    for (let j = 0; j < preview; j++) {
      const start = payload.start + j * Number(stride);
      const symbol = readName(pool, start) || 'Symbol ' + j;
      const info = bytes[start + 4];
      const binding = named({ 0: 'LOCAL', 1: 'GLOBAL', 2: 'WEAK' }, info >> 4);
      const symbolType = named({ 0: 'NOTYPE', 1: 'OBJECT', 2: 'FUNC', 3: 'SECTION', 4: 'FILE', 6: 'TLS' }, info & 15);
      (payload.children ??= []).push({
        id: record.id + '-sym-' + j, name: symbol, start, end: start + Number(stride) - 1,
        colorIndex: 7, category: 'index', summary: `${binding} ${symbolType} · ${hex(u64(start + 8))}`,
        fields: [
          field('Name', symbol, start, 4), field('Binding / type', binding + ' / ' + symbolType, start + 4, 1),
          field('Visibility', named({ 0: 'DEFAULT', 1: 'INTERNAL', 2: 'HIDDEN', 3: 'PROTECTED' }, bytes[start + 5] & 7), start + 5, 1),
          field('Section index', u16(start + 6), start + 6, 2),
          field('Value', hex(u64(start + 8)), start + 8, 8), field('Size', u64(start + 16), start + 16, 8),
        ],
      });
    }
  });
  // A load and its sections describe the same bytes. Count the union only once.
  const { accountedBytes, unaccountedBytes } = computeAccountedStats(bytes.length, loadRanges);
  if (accountedBytes) file.bloat.push({ label: 'PT_LOAD file bytes', bytes: accountedBytes, colorIndex: 3, regionId: loadRanges[0].id });
  if (unaccountedBytes) file.bloat.push({ label: 'Outside PT_LOAD', bytes: unaccountedBytes, colorIndex: 7 });
  return file;
}
