import type { ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

const magic = [100, 101, 120, 10, 48, 51, 53, 0];
const tables = [
  ['String IDs', 4], ['Type IDs', 4], ['Proto IDs', 12], ['Field IDs', 8],
  ['Method IDs', 8], ['Class definitions', 32], ['Data', 1],
] as const;
const previewLimit = 128;
const hex = (n: number, digits = 2) => n.toString(16).padStart(digits, '0');
const field = (key: string, value: string | number, offset: number, length: number): DecodedField =>
  ({ key, value: String(value), offset, length });

export interface DexField extends DecodedField { target?: string }
export interface DexEntry extends ByteRegion { fields: DexField[] }
export interface IntegrityCheck { name: string; offset: number; from: number; stored: string; computed?: string }
export interface DexData { checks: IntegrityCheck[]; pools: ByteRegion[]; extent: number }

export function detectDex(bytes: Uint8Array, _fileName?: string): boolean {
  return magic.every((value, index) => bytes[index] === value);
}

function adler32(bytes: Uint8Array) {
  let a = 1;
  let b = 0;
  for (const byte of bytes) {
    a = (a + byte) % 65521;
    b = (b + a) % 65521;
  }
  return hex(b * 65536 + a, 8);
}

// The plugin parses synchronously. Use one SHA-1 message schedule for all blocks.
function sha1(bytes: Uint8Array) {
  const state = Uint32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0);
  const constants = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];
  const words = new Uint32Array(80);
  const rotate = (n: number, bits: number) => (n << bits) | (n >>> (32 - bits));
  const padded = Math.ceil((bytes.length + 9) / 64) * 64;
  for (let pos = 0; pos < padded; pos += 64) {
    words.fill(0, 0, 16);
    for (let i = 0; i < 64; i++) {
      const at = pos + i;
      let byte = bytes[at] ?? 0;
      if (at === bytes.length) byte = 128;
      if (at >= padded - 8) byte = Math.floor(bytes.length * 8 / 256 ** (padded - 1 - at)) & 255;
      words[i >> 2] |= byte << (24 - (i % 4) * 8);
    }
    let [a, b, c, d, e] = state;
    for (let i = 0; i < 80; i++) {
      if (i >= 16) words[i] = rotate(words[i - 3] ^ words[i - 8] ^ words[i - 14] ^ words[i - 16], 1);
      const group = Math.floor(i / 20);
      let f = b ^ c ^ d;
      if (group === 0) f = (b & c) | (~b & d);
      if (group === 2) f = (b & c) | (b & d) | (c & d);
      const next = (rotate(a, 5) + f + e + constants[group] + words[i]) | 0;
      e = d;
      d = c;
      c = rotate(b, 30);
      b = a;
      a = next;
    }
    [a, b, c, d, e].forEach((value, i) => { state[i] += value; });
  }
  return Array.from(state, value => hex(value, 8)).join('');
}

type Issue = (code: string, message: string, start: number, end?: number, severity?: FormatDiagnostic['severity']) => void;

function readString(bytes: Uint8Array, start: number, end: number, issue: Issue) {
  let pos = start;
  let units = 0;
  for (let i = 0; i < 5; i++) {
    const byte = bytes[pos++];
    if (pos > end || (i === 4 && byte > 15)) {
      issue('STRING_ULEB', 'Invalid 32-bit UTF-16 length prefix.', start, Math.min(pos, end) - 1);
      return;
    }
    units += (byte & 127) * 2 ** (7 * i);
    if (byte < 128) break;
  }
  const prefix = field('utf16_size', units, start, pos - start);
  let text = '';
  const body = pos;
  while (pos < end) {
    const at = pos;
    const lead = bytes[pos++];
    if (lead === 0) {
      if (units !== text.length) issue('STRING_LENGTH', 'Length prefix disagrees with decoded UTF-16 units.', start, body - 1);
      return { text, end: at, fields: [prefix, field('MUTF-8 (terminated)', text, body, pos - body)] };
    }
    if (text.length === 2048) {
      issue('STRING_PREVIEW', 'String preview limited to 2048 UTF-16 units.', start, at - 1, 'info');
      return { text: text + '…', end: at - 1, fields: [prefix] };
    }
    let unit = lead;
    if (lead >= 128) {
      const width = lead < 224 ? 2 : 3;
      let valid = lead >= 192 && lead < 240 && at + width <= end;
      unit = lead & (width === 2 ? 31 : 15);
      for (let n = 1; valid && n < width; n++) {
        const byte = bytes[pos++];
        valid = (byte & 192) === 128;
        unit = (unit << 6) | (byte & 63);
      }
      if (!valid || (width === 2 && unit > 0 && unit < 128) || (width === 3 && unit < 2048)) {
        issue('MUTF8', 'Invalid modified UTF-8 code unit.', at, pos - 1);
        return;
      }
    }
    text += String.fromCharCode(unit);
  }
  issue('STRING_TERMINATOR', 'Missing string terminator inside the data section.', start, end - 1);
}

export function parseDex(bytes: Uint8Array): ParsedFile {
  const size = bytes.length;
  const data: DexData = { pools: [], checks: [], extent: size };
  const result: ParsedFile = {
    formatId: 'dex', formatName: 'Android DEX', summary: 'Incomplete DEX header',
    regions: [], diagnostics: [], bloat: [], data,
  };
  const issue: Issue = (code, message, start, end = start, severity = 'error') => {
    if (result.diagnostics.length > 256) return;
    if (result.diagnostics.length === 256) {
      result.diagnostics.push({ code: 'DIAGNOSTIC_LIMIT', message: 'Additional findings omitted after 256 diagnostics.',
        severity: 'info', start, end });
      return;
    }
    result.diagnostics.push({ code, message, severity, ...(size ? { start, end } : {}) });
  };
  if (size < 112) {
    issue('SHORT_HEADER', 'DEX 035 requires a 112-byte header.', 0, size - 1);
    return result;
  }
  if (!detectDex(bytes)) {
    result.summary = 'Unrecognized DEX magic';
    issue('BAD_MAGIC', 'Expected the DEX 035 signature.', 0, 7);
    return result;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const little = view.getUint32(40, true) !== 0x78563412;
  const word = (at: number) => view.getUint32(at, little);
  const half = (at: number) => view.getUint16(at, little);
  const declared = word(32);
  const extent = data.extent = Math.min(size, declared);
  const signature = Array.from(bytes.subarray(12, 32), b => hex(b)).join('');
  const fields = [field('Magic', 'dex\\n035\\0', 0, 8)];
  for (const [name, offset, from, stored, digest] of [
    ['Adler-32', 8, 12, hex(word(8), 8), adler32], ['SHA-1', 12, 32, signature, sha1],
  ] as const) {
    const computed = declared >= 112 && declared <= size ? digest(bytes.subarray(from, declared)) : undefined;
    data.checks.push({ name, offset, from, stored, computed });
    fields.push(field(name, stored, offset, from - offset));
    if (computed && stored !== computed) {
      issue(name === 'SHA-1' ? 'SHA1' : 'ADLER32', name + ' mismatch. Computed ' + computed, offset, from - 1);
    }
  }
  const header = ['file_size', 'header_size', 'endian_tag', 'link_size', 'link_off', 'map_off'];
  for (const [name] of tables) header.push(name + ' size', name + ' offset');
  header.forEach((key, i) => fields.push(field(key, word(32 + i * 4), 32 + i * 4, 4)));
  result.regions.push({ id: 'header', name: 'DEX header', start: 0, end: 111, category: 'header',
    colorIndex: 1, summary: little ? 'Little endian' : 'Reverse endian', fields });
  if (declared !== size) issue('FILE_SIZE', 'Declared ' + declared + ' bytes, received ' + size + '.', 32, 35);
  if (word(36) !== 112) issue('HEADER_SIZE', 'Expected a 112-byte header.', 36, 39);
  if (word(40) !== 0x12345678) issue('ENDIAN_TAG', 'Invalid endian tag.', 40, 43);

  const sections = new Map<number, ByteRegion>();
  for (const [i, [name, width]] of [...tables, ['Link data', 1] as const].entries()) {
    const at = i === 7 ? 44 : 56 + i * 8;
    const count = word(at);
    const start = word(at + 4);
    const end = start + count * width - 1;
    if (!count && !start) continue;
    if ((i === 1 || i === 2) && count > 65535) {
      issue('POOL_SIZE', name + ' exceeds the DEX 035 limit of 65535 entries.', at, at + 3);
    }
    if (i === 6 && count % 4) issue('DATA_SIZE', 'Data size must be a multiple of four bytes.', at, at + 3);
    if (!count || start < 112 || (i !== 7 && start % 4) || end >= extent) {
      issue('SECTION_RANGE', name + ' has an invalid size or offset.', at, at + 7);
      continue;
    }
    if (result.regions.some(r => start <= r.end && end >= r.start)) {
      issue('SECTION_OVERLAP', name + ' overlaps an earlier section.', at, at + 7);
      continue;
    }
    const section: ByteRegion = { id: 'section-' + i, name, start, end, children: [],
      category: i >= 6 ? 'payload' : 'index', colorIndex: (i % 7 + 2) as ColorIndex,
      summary: i >= 6 ? count + ' bytes' : count + ' entries × ' + width + ' bytes' };
    sections.set(i, section);
    result.regions.push(section);
    if (i < 5) data.pools.push(section);
  }
  const payload = sections.get(6);
  const inData = (at: number, length: number) =>
    !!payload && at >= payload.start && at + length - 1 <= payload.end;
  const map = word(52);
  const mapRanges = new Map<number, { start: number; end: number }>();
  if (!inData(map, 4) || map % 4) {
    issue('MAP_OFFSET', 'map_off must point to an aligned map list in data.', 52, 55);
  } else {
    const count = word(map);
    if (!count || !inData(map, 4 + count * 12) || count > 65536) {
      issue('MAP_RANGE', 'Invalid map list length.', map, map + 3);
    } else {
      const seen = new Set<number>();
      const boundaries: { kind: number; offset: number }[] = [];
      let previous = -1;
      for (let n = 0; n < count; n++) {
        const at = map + 4 + n * 12;
        const kind = half(at);
        const items = word(at + 4);
        const offset = word(at + 8);
        boundaries.push({ kind, offset });
        if (seen.has(kind) || !items || offset <= previous || offset >= extent || half(at + 2)) {
          issue('MAP_ITEM', 'Duplicate type, invalid offset order, count or reserved word.', at, at + 11);
        }
        seen.add(kind);
        previous = offset;
        if (kind <= 6 || kind === 0x1000) {
          const expectedCount = kind > 0 && kind <= 6 ? word(56 + (kind - 1) * 8) : 1;
          const expectedStart = kind === 0 ? 0 : kind === 0x1000 ? map : word(60 + (kind - 1) * 8);
          if (items !== expectedCount || offset !== expectedStart) {
            issue('MAP_DIRECTORY', 'Map item disagrees with the header directory.', at + 4, at + 11);
          }
        }
      }
      if (payload && boundaries.every((b, i) => b.offset < extent && (!i || b.offset > boundaries[i - 1].offset))
          && seen.size === boundaries.length) {
        boundaries.forEach(({ kind, offset }, i) => {
          mapRanges.set(kind, { start: offset, end: Math.min(payload.end + 1, boundaries[i + 1]?.offset ?? extent) });
        });
      }
      for (const kind of [0, 1, 2, 3, 4, 5, 6, 0x1000]) {
        if (!seen.has(kind) && (kind === 0 || kind === 0x1000 || word(56 + (kind - 1) * 8))) {
          issue('MAP_MISSING', 'Missing map item for type 0x' + hex(kind, 4) + '.', map, map + 3);
        }
      }
      payload?.children?.push({ id: 'map', name: 'Map list', start: map, end: map + 3 + count * 12,
        category: 'metadata', colorIndex: 8, summary: count + ' section descriptors' });
    }
  }

  const items = new Map<string, DexEntry>();
  function dataItem(kind: string, start: number, end: number, summary: string, fields: DexField[]) {
    const id = kind + '-' + start;
    const item: DexEntry = { id, start, end, name: kind, summary, fields, category: 'payload', colorIndex: 8 };
    items.set(id, item);
    payload?.children?.push(item);
    return item;
  }
  function reference(key: string, pool: number, at: number, length: number): DexField {
    const index = length === 2 ? half(at) : word(at);
    const target = sections.get(pool)?.children?.[index];
    if (index >= word(56 + pool * 8)) {
      issue('ID_INDEX', key + ' exceeds the ' + tables[pool][0] + ' count.', at, at + length - 1);
    }
    return { ...field(key, target?.summary ?? '#' + index, at, length), target: target?.id };
  }
  function parameters(at: number) {
    const start = word(at);
    if (!start) return field('parameters_off', '()', at, 4);
    const range = mapRanges.get(0x1001);
    if (start % 4 || !inData(start, 4) || !inData(start, 4 + word(start) * 2)
        || (range && (start < range.start || start + 4 + word(start) * 2 > range.end))) {
      issue('PARAMETERS_RANGE', 'Prototype parameters extend outside aligned data.', at, at + 3);
      return field('parameters_off', '?', at, 4);
    }
    let item = items.get('type_list-' + start);
    if (!item) {
      const count = word(start);
      const types = Array.from({ length: Math.min(count, previewLimit) },
        (_, i) => reference('type_idx[' + i + ']', 1, start + 4 + i * 2, 2));
      const suffix = count > types.length ? '…)' : ')';
      const signature = '(' + types.map(t => t.value).join('') + suffix;
      item = dataItem('type_list', start, start + 3 + count * 2, signature, [field('size', count, start, 4), ...types]);
    }
    return { ...field('parameters_off', item.summary, at, 4), target: item.id };
  }
  for (const [pool, section] of sections) {
    if (pool >= 5) continue;
    const width = tables[pool][1];
    const count = word(56 + pool * 8);
    if (count > previewLimit) {
      issue('POOL_PREVIEW', 'Showing the first ' + previewLimit + ' ' + section.name + '.',
        56 + pool * 8, 59 + pool * 8, 'info');
    }
    for (let index = 0; index < Math.min(count, previewLimit); index++) {
      const at = section.start + index * width;
      let fields: DexField[];
      let summary: string;
      if (pool === 0) {
        const start = word(at);
        const range = mapRanges.get(0x2002);
        let item = items.get('string_data-' + start);
        if (!inData(start, 1) || (range && (start < range.start || start >= range.end))) {
          issue('STRING_OFFSET', 'string_data_off points outside the string data area.', at, at + 3);
        } else if (!item && payload) {
          const str = readString(bytes, start, range?.end ?? payload.end + 1, issue);
          if (str) item = dataItem('string_data', start, str.end, str.text, str.fields);
        }
        fields = [{ ...field('string_data_off', '0x' + hex(start), at, 4), target: item?.id }];
        summary = item?.summary ?? '?';
      } else if (pool === 1) {
        if (index > 0 && word(at) <= word(at - width)) {
          issue('TYPE_ORDER', 'Type descriptor indices must be unique and strictly increasing.', at, at + 3);
        }
        fields = [reference('descriptor_idx', 0, at, 4)];
        summary = fields[0].value;
      } else if (pool === 2) {
        fields = [reference('shorty_idx', 0, at, 4), reference('return_type_idx', 1, at + 4, 4), parameters(at + 8)];
        summary = fields[2].value + fields[1].value;
      } else {
        const isField = pool === 3;
        fields = [reference('class_idx', 1, at, 2),
          reference(isField ? 'type_idx' : 'proto_idx', isField ? 1 : 2, at + 2, 2),
          reference('name_idx', 0, at + 4, 4)];
        summary = fields[0].value + '->' + fields[2].value + (isField ? ':' : '') + fields[1].value;
      }
      section.children?.push({ id: section.id + '-' + index, name: section.name + ' [' + index + ']',
        start: at, end: at + width - 1, category: 'index', colorIndex: section.colorIndex, fields, summary });
    }
  }
  if (declared >= 112 && declared < size) {
    result.regions.push({ id: 'overlay', name: 'Appended bytes', start: declared, end: size - 1,
      category: 'trailer', colorIndex: 7, summary: 'Outside the declared DEX file' });
    issue('OVERLAY', 'Bytes follow the declared DEX file.', declared, size - 1, 'warning');
  }
  result.bloat = result.regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id }));
  result.summary = 'DEX 035 · ' + word(56) + ' strings · ' + word(88) + ' methods · ' + word(96) + ' class definitions';
  return result;
}
