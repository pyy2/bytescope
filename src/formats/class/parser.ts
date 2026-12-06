import type { ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

const MAGIC = 0xcafebabe;
const tags: Record<number, string> = {
  1: 'Utf8', 3: 'Integer', 4: 'Float', 5: 'Long', 6: 'Double', 7: 'Class',
  8: 'String', 9: 'Fieldref', 10: 'Methodref', 11: 'InterfaceMethodref',
  12: 'NameAndType', 15: 'MethodHandle', 16: 'MethodType', 17: 'Dynamic',
  18: 'InvokeDynamic', 19: 'Module', 20: 'Package',
};

export function detectClass(bytes: Uint8Array, _fileName?: string): boolean {
  if (bytes.length < 4) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // Universal Mach-O also uses CAFEBABE, followed by a small architecture count.
  return view.getUint32(0) === MAGIC && (bytes.length < 8 || view.getUint16(6) >= 45);
}

type Owner = 'class' | 'field' | 'method';
const flags: Record<Owner, Record<number, string>> = {
  class: { 1: 'public', 16: 'final', 32: 'super', 512: 'interface', 1024: 'abstract',
    4096: 'synthetic', 8192: 'annotation', 16384: 'enum', 32768: 'module' },
  field: { 1: 'public', 2: 'private', 4: 'protected', 8: 'static', 16: 'final',
    64: 'volatile', 128: 'transient', 4096: 'synthetic', 16384: 'enum' },
  method: { 1: 'public', 2: 'private', 4: 'protected', 8: 'static', 16: 'final',
    32: 'synchronized', 64: 'bridge', 128: 'varargs', 256: 'native', 1024: 'abstract',
    2048: 'strict', 4096: 'synthetic' },
};

interface Constant {
  tag: number;
  region: ByteRegion;
  refs: { index: number; offset: number; expected: number[] }[];
}

function modifiedUtf8(bytes: Uint8Array, start: number, end: number) {
  let text = '';
  let invalid: number | undefined;
  for (let i = start; i < end;) {
    const offset = i;
    const a = bytes[i++];
    const b = bytes[i];
    const c = bytes[i + 1];
    let unit = 0xfffd;
    if (a > 0 && a < 128) {
      unit = a;
    } else if (i < end && (b & 0xc0) === 0x80 &&
      ((a >= 0xc2 && a <= 0xdf) || (a === 0xc0 && b === 0x80))) {
      unit = ((a & 31) << 6) | (b & 63);
      i++;
    } else if (i + 1 < end && a >= 0xe0 && a <= 0xef && (b & 0xc0) === 0x80 &&
      (c & 0xc0) === 0x80 && (a !== 0xe0 || b >= 0xa0)) {
      unit = ((a & 15) << 12) | ((b & 63) << 6) | (c & 63);
      i += 2;
    } else {
      invalid ??= offset;
    }
    text += String.fromCharCode(unit);
  }
  return { text, invalid };
}

export function parseClass(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const pool: Constant[] = [];
  const stop = Symbol('stop parsing');
  let pos = 0;
  let limit = bytes.length;
  let regionCount = 0;
  let className = '';
  let version = '';
  let major = 0;

  function issue(code: string, message: string, offset: number, length = 1) {
    const start = Math.min(offset, bytes.length - 1);
    diagnostics.push({
      severity: code === 'CLASS_TRAILING_BYTES' ? 'warning' : 'error', code, message,
      ...(start >= 0 && { start, end: Math.min(bytes.length - 1, start + length - 1) }),
    });
  }

  function take(n: number) {
    const start = pos;
    if (n > limit - pos) {
      issue('CLASS_TRUNCATED', `Expected ${n} bytes, found ${limit - pos}.`, pos, Math.max(1, limit - pos));
      pos = limit;
      throw stop;
    }
    pos += n;
    return start;
  }
  const u2 = () => view.getUint16(take(2));
  const u4 = () => view.getUint32(take(4));

  function section(parent: ByteRegion | null, id: string, name: string, colorIndex: ColorIndex,
    category: ByteRegion['category'], read: (r: ByteRegion) => void) {
    if (++regionCount > 150000) {
      issue('CLASS_INSPECTION_LIMIT', 'Class structure exceeds the inspection limit.', pos);
      throw stop;
    }
    const r: ByteRegion = { id, name, colorIndex, category, start: pos, end: pos, summary: '' };
    try {
      read(r);
    } finally {
      if (pos > r.start) {
        r.end = pos - 1;
        const siblings = parent ? (parent.children ??= []) : regions;
        siblings.push(r);
      }
    }
  }

  function field(r: ByteRegion, key: string, value: string | number, offset: number, length: number) {
    (r.fields ??= []).push({ key, value: String(value), offset, length });
  }

  function count(r: ByteRegion, key: string) {
    const value = u2();
    field(r, key, value, pos - 2, 2);
    return value;
  }

  function check(index: number, expected: number[], offset: number) {
    if (pool[index] && expected.includes(pool[index].tag)) return true;
    issue('CLASS_BAD_REFERENCE', `Expected ${expected.map(tag => tags[tag]).join(' or ')} at #${index}.`, offset, 2);
    return false;
  }

  function nameAt(index: number, tag: number, offset: number) {
    if (!check(index, [tag], offset)) return `#${index}`;
    const entry = pool[index];
    if (tag === 7) return pool[entry.refs[0].index]?.region.summary ?? `#${index}`;
    return entry.region.summary;
  }

  function access(r: ByteRegion, owner: Owner) {
    const value = u2();
    const names = Object.entries(flags[owner]).filter(([mask]) => value & Number(mask));
    const label = names.map(([, name]) => name).join(' ');
    field(r, 'Access flags', `${hexOffset(value)} ${label}`.trim(), pos - 2, 2);
    return label;
  }

  function readPool(r: ByteRegion) {
    const slots = count(r, 'constant_pool_count');
    if (!slots) {
      issue('CLASS_POOL_COUNT', 'The pool count must include the reserved zero slot.', r.start, 2);
      throw stop;
    }
    for (let i = 1; i < slots; i++) {
      section(r, `cp-${i}`, `#${i}`, 2, 'index', entry => {
        const tag = bytes[take(1)];
        entry.name += ' ' + (tags[tag] ?? 'Unknown');
        field(entry, 'Tag', tag, entry.start, 1);
        const constant: Constant = { tag, region: entry, refs: [] };
        pool[i] = constant;
        function reference(key: string, ...expected: number[]) {
          const index = u2();
          constant.refs.push({ index, offset: pos - 2, expected });
          field(entry, key, `#${index}`, pos - 2, 2);
        }
        switch (tag) {
          case 1: {
            const size = count(entry, 'UTF byte length');
            const start = take(size);
            const decoded = modifiedUtf8(bytes, start, pos);
            entry.summary = decoded.text;
            if (decoded.invalid !== undefined) {
              issue('CLASS_INVALID_UTF8', 'Invalid modified UTF-8 in constant.', decoded.invalid);
            }
            break;
          }
          case 3: entry.summary = String(view.getInt32(take(4))); break;
          case 4: entry.summary = String(view.getFloat32(take(4))); break;
          case 5: entry.summary = String(view.getBigInt64(take(8))); break;
          case 6: entry.summary = String(view.getFloat64(take(8))); break;
          case 7: case 19: case 20: reference('Name', 1); break;
          case 8: reference('String', 1); break;
          case 16: reference('Descriptor', 1); break;
          case 9: case 10: case 11:
            reference('Class', 7);
            reference('Name and type', 12);
            break;
          case 12:
            reference('Name', 1);
            reference('Descriptor', 1);
            break;
          case 15: {
            const kind = bytes[take(1)];
            field(entry, 'Reference kind', kind, pos - 1, 1);
            if (kind < 1 || kind > 9) issue('CLASS_HANDLE_KIND', 'Invalid method handle kind.', pos - 1);
            if (kind <= 4) reference('Member', 9);
            else if (kind === 9) reference('Member', 11);
            else if ((kind === 6 || kind === 7) && major >= 52) reference('Member', 10, 11);
            else reference('Member', 10);
            break;
          }
          case 17: case 18:
            count(entry, 'Bootstrap method index');
            reference('Name and type', 12);
            break;
          default:
            issue('CLASS_UNKNOWN_TAG', `Unknown constant pool tag ${tag} at #${i}.`, entry.start);
            throw stop;
        }
        if (tag === 5 || tag === 6) {
          i++; // The slot following a wide constant is reserved.
          if (i >= slots) {
            issue('CLASS_WIDE_SLOT', 'Long and Double constants require two pool slots.', entry.start);
          }
        }
      });
    }
    for (const constant of pool) {
      if (!constant?.refs.length) continue;
      constant.region.summary = constant.refs.map(({ index, offset, expected }) => {
        const valid = check(index, expected, offset);
        return valid && pool[index].tag === 1 ? pool[index].region.summary : `#${index}`;
      }).join(' · ');
    }
    r.summary = `${r.children?.length ?? 0} constants`;
  }

  function attributes(parent: ByteRegion, owner: Owner | 'code') {
    const total = count(parent, 'attributes_count');
    for (let i = 0; i < total; i++) {
      section(parent, `attr-${pos}`, 'Attribute', 6, 'metadata', r => {
        const nameIndex = count(r, 'attribute_name_index');
        r.name = nameAt(nameIndex, 1, r.start);
        const size = u4();
        field(r, 'attribute_length', size, pos - 4, 4);
        r.summary = `${size} payload bytes`;
        if (size > limit - pos) {
          issue('CLASS_ATTRIBUTE_LENGTH', `${r.name} extends beyond its container.`, pos - 4, 4);
          pos = limit;
          throw stop;
        }
        const end = pos + size;
        if (owner === 'method' && r.name === 'Code') {
          const outerLimit = limit;
          limit = end;
          try {
            count(r, 'max_stack');
            count(r, 'max_locals');
            const length = u4();
            field(r, 'code_length', length, pos - 4, 4);
            section(r, `code-${pos}`, 'Bytecode', 5, 'code', code => {
              take(length);
              code.summary = `${length} instruction bytes`;
            });
            const handlers = count(r, 'exception_table_length');
            take(8 * handlers);
            attributes(r, 'code');
            if (pos < end) issue('CLASS_CODE_LENGTH', 'Extra bytes inside Code attribute.', pos, end - pos);
          } finally {
            limit = outerLimit;
          }
        } else if (r.name === 'SourceFile' || r.name === 'ConstantValue') {
          if (size === 2) {
            const index = count(r, 'Constant pool index');
            if (r.name === 'SourceFile') r.summary = nameAt(index, 1, pos - 2);
            else if (check(index, [3, 4, 5, 6, 8], pos - 2)) r.summary = pool[index].region.summary;
          } else {
            issue('CLASS_ATTRIBUTE_LENGTH', `${r.name} requires a two-byte payload.`, pos - 4, 4);
          }
        }
        pos = end;
      });
    }
  }

  function members(owner: 'field' | 'method') {
    const label = owner === 'field' ? 'Fields' : 'Methods';
    const color = owner === 'field' ? 4 : 5;
    section(null, owner + 's', label, color, 'metadata', table => {
      const total = count(table, owner + 's_count');
      table.summary = String(total);
      for (let i = 0; i < total; i++) {
        section(table, `${owner}-${i}`, label.slice(0, -1), color, 'metadata', r => {
          const modifiers = access(r, owner);
          const name = count(r, 'name_index');
          r.name = nameAt(name, 1, pos - 2);
          const descriptor = count(r, 'descriptor_index');
          r.summary = [modifiers, nameAt(descriptor, 1, pos - 2)].filter(Boolean).join(' · ');
          attributes(r, owner);
        });
      }
    });
  }

  try {
    section(null, 'header', 'Class header', 1, 'header', r => {
      const magic = u4();
      field(r, 'Magic', hexOffset(magic, 8), 0, 4);
      if (magic !== MAGIC) {
        issue('CLASS_MAGIC', 'Expected CAFEBABE signature.', 0, 4);
        throw stop;
      }
      const minor = count(r, 'Minor version');
      major = count(r, 'Major version');
      if (major < 45 || (major >= 56 && minor !== 0 && minor !== 65535)) {
        issue('CLASS_VERSION', `Invalid class version ${major}.${minor}.`, 4, 4);
      }
      const release = major === 45 ? '1.0/1.1' : major < 49 ? `1.${major - 44}` : String(major - 44);
      version = major < 45 ? 'Unknown release' : `Java ${release}${minor === 65535 && major >= 56 ? ' preview' : ''}`;
      r.summary = `${major}.${minor} · ${version}`;
    });
    section(null, 'pool', 'Constant pool', 2, 'index', readPool);
    section(null, 'declaration', 'Class declaration', 3, 'metadata', r => {
      const modifiers = access(r, 'class');
      const self = count(r, 'this_class');
      className = nameAt(self, 7, pos - 2);
      const base = count(r, 'super_class');
      r.summary = `${modifiers} ${className}`.trim();
      if (base) r.summary += ' extends ' + nameAt(base, 7, pos - 2);
      const interfaces = count(r, 'interfaces_count');
      for (let i = 0; i < interfaces; i++) {
        const index = u2();
        field(r, 'Interface', nameAt(index, 7, pos - 2), pos - 2, 2);
      }
    });
    members('field');
    members('method');
    section(null, 'attributes', 'Class attributes', 6, 'metadata', r => attributes(r, 'class'));
    if (pos < limit) {
      section(null, 'overlay', 'Trailing bytes', 8, 'trailer', r => {
        r.summary = `${limit - pos} bytes after the final class attribute`;
        issue('CLASS_TRAILING_BYTES', r.summary, pos, limit - pos);
        pos = limit;
      });
    }
  } catch (error) {
    if (error !== stop) throw error;
  }

  return {
    formatId: 'class', formatName: 'JVM Class File',
    summary: [className || 'Class file', version].filter(Boolean).join(' · '),
    regions, diagnostics,
    bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
