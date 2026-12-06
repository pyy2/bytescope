import type { ByteRegion, DecodedField, ParsedFile } from '../../core/types';

const THIN = 0xcffaedfe;
const FAT = 0xcafebabe;
const cpuNames: Record<number, string> = { 7: 'i386', 12: 'arm', 0x01000007: 'x86_64', 0x0100000c: 'arm64' };
const fileTypes: Record<number, string> = {
  1: 'MH_OBJECT', 2: 'MH_EXECUTE', 4: 'MH_CORE', 6: 'MH_DYLIB', 7: 'MH_DYLINKER', 8: 'MH_BUNDLE',
  9: 'MH_DYLIB_STUB', 10: 'MH_DSYM', 11: 'MH_KEXT_BUNDLE', 12: 'MH_FILESET',
};
const libraryCommands: Record<number, string> = {
  12: 'LC_LOAD_DYLIB', 13: 'LC_ID_DYLIB', 0x80000018: 'LC_LOAD_WEAK_DYLIB',
  0x8000001f: 'LC_REEXPORT_DYLIB', 0x80000023: 'LC_LOAD_UPWARD_DYLIB',
};
const otherCommands: Record<number, string> = {
  2: 'LC_SYMTAB', 11: 'LC_DYSYMTAB', 14: 'LC_LOAD_DYLINKER', 27: 'LC_UUID',
  29: 'LC_CODE_SIGNATURE', 38: 'LC_FUNCTION_STARTS', 41: 'LC_DATA_IN_CODE', 50: 'LC_BUILD_VERSION',
  0x8000001c: 'LC_RPATH', 0x80000022: 'LC_DYLD_INFO_ONLY', 0x80000028: 'LC_MAIN',
  0x80000033: 'LC_DYLD_EXPORTS_TRIE', 0x80000034: 'LC_DYLD_CHAINED_FIXUPS',
};
const hex = (n: number | bigint) => '0x' + n.toString(16);
function architecture(cpu: number, subtype: number) {
  const model = subtype & 0xffffff;
  if (cpu === 0x01000007 && model === 8) return 'x86_64h';
  if (cpu === 0x0100000c) {
    const armModels: Record<number, string> = { 2: 'arm64e', 3: 'arm64.x1', 12: 'arm64e.x1' };
    return armModels[model] ?? 'arm64';
  }
  return cpuNames[cpu] ?? 'CPU ' + hex(cpu);
}
const version = (n: number) => [n >>> 16, (n >>> 8) & 255, n & 255].join('.');
const protection = (n: number) => [1, 2, 4].map((bit, i) => n & bit ? 'rwx'[i] : '-').join('');
const decoder = new TextDecoder();

interface Section extends ByteRegion { content?: ByteRegion }
interface Command extends ByteRegion {
  fields: DecodedField[];
  mapping?: { file: string; fileSize: string; vm: string; vmSize: string; highVM: boolean };
  children?: Section[];
}
export interface MachSlice {
  arch: string;
  base: number;
  size: number;
  entry?: ByteRegion;
  header?: ByteRegion;
  payload?: ByteRegion;
  commands: Command[];
}
export interface MachLayout { slices: MachSlice[] }

export function detect(bytes: Uint8Array, _fileName?: string): boolean {
  if (bytes.length < 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  if (view.getUint32(0) === THIN) return true;
  if (view.getUint32(0) !== FAT || bytes.length < 8) return false;
  const count = view.getUint32(4);
  if (!count || count > 256 || 8 + count * 20 > bytes.length) return false;
  // A Java class stores its minor/major version in the architecture count word.
  if (count < 45) return true;
  const first = view.getUint32(16);
  return first >= 8 + count * 20 && first + 4 <= bytes.length && view.getUint32(first) === THIN;
}

function field(key: string, value: string | number, offset: number, length = 4): DecodedField {
  return { key, value: String(value), offset, length };
}

function region(start: number, length: number, name: string, summary: string,
  colorIndex: ByteRegion['colorIndex'], category: ByteRegion['category']): ByteRegion {
  return { id: `macho-${category}-${start}`, start, end: start + length - 1, name, summary, colorIndex, category };
}

export function parse(bytes: Uint8Array, _fileName?: string): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const le = (p: number) => view.getUint32(p, true);
  const be = (p: number) => view.getUint32(p);
  const wide = (p: number) => view.getBigUint64(p, true);
  const nameAt = (p: number) => decoder.decode(bytes.subarray(p, p + 16)).split('\0')[0];
  const data: MachLayout = { slices: [] };
  const result: ParsedFile = {
    formatId: 'macho', formatName: 'Mach-O Binary', summary: 'Incomplete Mach-O image',
    regions: [], diagnostics: [], bloat: [], data,
  };
  let recordsLeft = 8192; // Shared across slices, including nested section records.

  function issue(code: string, message: string, start: number, length = 4, warning = false) {
    result.diagnostics.push({
      severity: warning ? 'warning' : 'error', code, message,
      ...(start < bytes.length && { start, end: Math.min(bytes.length, start + length) - 1 }),
    });
  }

  function segment(cmd: Command, slice: MachSlice, payloadStart: number) {
    const p = cmd.start;
    const vm = wide(p + 24), vmSize = wide(p + 32), file = wide(p + 40), fileSize = wide(p + 48);
    const max = le(p + 56), initial = le(p + 60), count = le(p + 64);
    cmd.mapping = { file: hex(file), fileSize: hex(fileSize), vm: hex(vm), vmSize: hex(vmSize), highVM: !!(le(p + 68) & 1) };
    cmd.summary = nameAt(p + 8) || '(unnamed segment)';
    cmd.fields.push(
      field('Segment', cmd.summary, p + 8, 16), field('VM address', hex(vm), p + 24, 8),
      field('VM size', hex(vmSize), p + 32, 8), field('File offset', hex(file), p + 40, 8),
      field('File size', hex(fileSize), p + 48, 8), field('Maximum protection', protection(max), p + 56),
      field('Initial protection', protection(initial), p + 60), field('Sections', count, p + 64),
      field('Segment flags', hex(le(p + 68)), p + 68),
    );
    if (fileSize && file + fileSize > BigInt(slice.size)) issue('segment-range', 'File mapping exceeds its slice.', p + 40, 16);
    if (initial & ~max) issue('protection', 'Initial permissions exceed the maximum.', p + 60);
    if ((initial & 6) === 6) issue('writable-code', 'Segment requests both write and execute access.', p + 60, 4, true);
    const available = Math.floor((cmd.end - p + 1 - 72) / 80);
    if (count > available) issue('sections', 'Section count exceeds the segment command.', p + 64);
    cmd.children = [];
    for (let i = 0; i < Math.min(count, available); i++) {
      if (!recordsLeft) {
        issue('record-limit', 'Section inspection limit reached.', p + 64, 4, true);
        break;
      }
      recordsLeft--;
      const s = p + 72 + i * 80;
      const addr = wide(s + 32), size = wide(s + 40), offset = le(s + 48), flags = le(s + 64);
      const zeroFill = [1, 12, 18].includes(flags & 255);
      const record: Section = region(s, 80, nameAt(s), nameAt(s + 16), 6, 'index');
      record.fields = [
        field('Section', record.name, s, 16), field('Segment', record.summary, s + 16, 16),
        field('VM address', hex(addr), s + 32, 8), field('Size', hex(size), s + 40, 8),
        field('File offset', offset, s + 48), field('Alignment', '2^' + le(s + 52), s + 52),
        field('Relocation offset', le(s + 56), s + 56), field('Relocations', le(s + 60), s + 60),
        field('Section flags', hex(flags), s + 64),
      ];
      cmd.children.push(record);
      if (addr < vm || addr + size > vm + vmSize) issue('section-vm', 'Section exceeds its VM mapping.', s + 32, 16);
      if (!size || zeroFill) continue;
      const end = BigInt(offset) + size;
      if (slice.base + offset < payloadStart || BigInt(offset) < file || end > file + fileSize || end > BigInt(slice.size)) {
        issue('section-range', 'Section data falls outside the segment or intersects load metadata.', s + 48);
        continue;
      }
      record.content = region(slice.base + offset, Number(size), record.name, cmd.summary, 7,
        flags & 0x80000400 ? 'code' : 'payload');
    }
  }

  function library(cmd: Command) {
    const p = cmd.start;
    const path = le(p + 8);
    cmd.fields.push(field('Name offset', path, p + 8), field('Timestamp', le(p + 12), p + 12),
      field('Current version', version(le(p + 16)), p + 16), field('Compatibility version', version(le(p + 20)), p + 20));
    if (path < 24 || p + path > cmd.end) {
      issue('dylib-path', 'Library path offset points outside the command string area.', p + 8);
      return;
    }
    const text = bytes.subarray(p + path, cmd.end + 1);
    const nul = text.indexOf(0);
    if (nul <= 0) {
      issue('dylib-path', 'Library path is empty or missing its terminator.', p + path, nul === 0 ? 1 : text.length);
      return;
    }
    cmd.summary = decoder.decode(text.subarray(0, Math.min(nul, 1024))) + (nul > 1024 ? '…' : '');
    cmd.fields.push(field('Install name', cmd.summary, p + path, nul + 1));
  }

  function thin(slice: MachSlice, expectedCpu?: number, expectedSubtype?: number) {
    const { base, size } = slice;
    if (size < 32 || be(base) !== THIN) {
      issue('thin-header', 'Expected a complete little-endian 64-bit Mach-O header.', base, Math.min(4, size));
      return;
    }
    const cpu = le(base + 4), subtype = le(base + 8), count = le(base + 16), span = le(base + 20);
    const type = fileTypes[le(base + 12)] ?? hex(le(base + 12));
    const flags = le(base + 24);
    const flagNames = [[1, 'NOUNDEFS'], [4, 'DYLDLINK'], [128, 'TWOLEVEL'], [0x200000, 'PIE']] as const;
    const flagText = [hex(flags), ...flagNames.filter(([bit]) => flags & bit).map(([, name]) => name)].join(' ');
    slice.arch = architecture(cpu, subtype);
    const header = region(base, 32, slice.arch + ' header', type, 2, 'header');
    slice.header = header;
    header.fields = [
      field('Magic', 'MH_MAGIC_64', base), field('CPU type', slice.arch, base + 4),
      field('CPU subtype', hex(subtype), base + 8), field('File type', type, base + 12),
      field('Load commands', count, base + 16), field('Command bytes', span, base + 20),
      field('Flags', flagText, base + 24), field('Reserved', hex(le(base + 28)), base + 28),
    ];
    result.regions.push(header);
    if (!slice.entry) result.summary = `${slice.arch} · ${type} · ${count} load commands`;
    if (expectedCpu !== undefined && cpu !== expectedCpu) issue('cpu-mismatch', 'CPU differs from the slice descriptor.', base + 4);
    if (expectedSubtype !== undefined && subtype !== expectedSubtype) issue('subtype-mismatch', 'CPU subtype differs from the descriptor.', base + 8);
    const limit = base + Math.min(32 + span, size);
    if (span > size - 32) issue('command-table', 'Declared load command area extends beyond the slice.', base + 20);
    let pos = base + 32;
    for (let i = 0; i < count; i++) {
      if (pos + 8 > limit) {
        issue('command-count', 'Command area ends before the declared count.', base + 16);
        break;
      }
      if (!recordsLeft) {
        issue('record-limit', 'Load command inspection limit reached.', pos, 8, true);
        break;
      }
      recordsLeft--;
      const id = le(pos), length = le(pos + 4);
      if (length < 8 || length % 8 || length > limit - pos) {
        issue('command-size', 'Command size must fit the table and be a positive multiple of eight.', pos + 4);
        break;
      }
      const name = id === 25 ? 'LC_SEGMENT_64' : libraryCommands[id] ?? otherCommands[id] ?? 'LC ' + hex(id);
      const cmd: Command = {
        ...region(pos, length, name, length + ' bytes', id === 25 ? 3 : 5, 'metadata'),
        fields: [field('Command', hex(id), pos), field('Command size', length, pos + 4)],
      };
      result.regions.push(cmd);
      slice.commands.push(cmd);
      if (length < (id === 25 ? 72 : libraryCommands[id] ? 24 : 8)) {
        issue('short-command', name + ' body is incomplete.', pos + 4);
      } else if (id === 25) segment(cmd, slice, limit);
      else if (libraryCommands[id]) library(cmd);
      pos += length;
    }
    if (slice.commands.length === count && pos < limit) issue('command-span', 'Bytes remain after the last command.', pos, limit - pos);
    if (limit < base + size) {
      const payload = region(limit, base + size - limit, 'Slice data', slice.arch, 8, 'payload');
      const sections = slice.commands.flatMap(cmd => cmd.children ?? []).filter(s => s.content);
      sections.sort((a, b) => a.content!.start - b.content!.start);
      payload.children = [];
      let next = limit;
      for (const section of sections) {
        const content = section.content!;
        if (content.start < next) {
          issue('section-overlap', 'Section overlaps another file-backed section.', section.start + 48);
          delete section.content;
        } else {
          content.id = 'macho-section-data-' + content.start;
          payload.children.push(content);
          next = content.end + 1;
        }
      }
      slice.payload = payload;
      result.regions.push(payload);
    }
  }

  function universal() {
    const count = be(4), tableEnd = 8 + count * 20;
    result.summary = `Universal binary · ${count} architecture slices`;
    const header = region(0, 8, 'Universal header', result.summary, 1, 'header');
    header.fields = [field('Magic', 'FAT_MAGIC', 0), field('Architectures', count, 4)];
    result.regions.push(header);
    if (!count || count > 256 || tableEnd > bytes.length) {
      issue('fat-count', 'Invalid, incomplete or oversized architecture table.', 4);
      return;
    }
    const spans: MachSlice[] = [];
    const seen = new Set<string>();
    for (let p = 8; p < tableEnd; p += 20) {
      const cpu = be(p), subtype = be(p + 4), base = be(p + 8), size = be(p + 12), align = be(p + 16);
      const arch = architecture(cpu, subtype);
      const entry = region(p, 20, arch + ' slice', `${size} bytes at ${hex(base)}`, 4, 'index');
      entry.fields = [field('CPU type', arch, p), field('CPU subtype', hex(subtype), p + 4),
        field('Slice offset', base, p + 8), field('Slice size', size, p + 12), field('Alignment', '2^' + align, p + 16)];
      result.regions.push(entry);
      const slice: MachSlice = { arch, entry, base, size, commands: [] };
      data.slices.push(slice);
      const identity = cpu + '/' + subtype;
      if (seen.has(identity)) issue('duplicate-arch', 'Duplicate CPU type and subtype.', p, 8);
      seen.add(identity);
      if (align > 31 || base % 2 ** align) issue('alignment', 'Slice offset violates its declared alignment.', p + 16);
      if (base + size > bytes.length) {
        issue('slice-range', `Slice ends at ${hex(base + size)}, beyond the ${bytes.length}-byte file.`, p + 8, 8);
        continue;
      }
      if (!size || base < tableEnd || spans.some(s => base < s.base + s.size && s.base < base + size)) {
        issue('slice-range', 'Slice is empty or intersects another structure.', p + 8, 8);
        continue;
      }
      spans.push(slice);
      thin(slice, cpu, subtype);
    }
    let cursor = tableEnd;
    for (const slice of [...data.slices].sort((a, b) => a.base - b.base)) {
      const start = Math.min(slice.base, bytes.length);
      if (start > cursor) {
        result.regions.push(region(cursor, start - cursor, 'Alignment gap', 'Between directory and slice extents', 8, 'padding'));
        const nonzero = bytes.subarray(cursor, start).findIndex(byte => byte !== 0);
        if (nonzero >= 0) issue('fat-padding', 'Nonzero data in universal alignment padding.', cursor + nonzero, 1, true);
      }
      cursor = Math.max(cursor, Math.min(bytes.length, slice.base + slice.size));
    }
    if (cursor < bytes.length) {
      result.regions.push(region(cursor, bytes.length - cursor, 'Universal trailer', 'Outside all declared slices', 8, 'trailer'));
      issue('fat-trailer', 'Extra bytes after the last architecture slice.', cursor, bytes.length - cursor, true);
    }
  }

  const magic = bytes.length >= 4 ? be(0) : 0;
  if (magic === THIN) {
    const slice: MachSlice = { arch: 'Mach-O', base: 0, size: bytes.length, commands: [] };
    data.slices.push(slice);
    thin(slice);
  } else if (magic === FAT && bytes.length >= 8) universal();
  else if (magic === FAT) issue('fat-header', 'Incomplete universal header.', 0, bytes.length);
  else issue('magic', 'Missing Mach-O signature.', 0);
  for (const r of result.regions) {
    result.bloat.push({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id });
  }
  return result;
}
