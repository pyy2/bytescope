import type { ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hex2, hexOffset } from '../../core/rangeIndex';

// Each entry identifies a specific CPython marshal layout, including its CR/LF suffix.
const minorVersions = new Map([
  [3394, 7], [3413, 8], [3425, 9], [3439, 10], [3495, 11],
  [3531, 12], [3571, 13], [3627, 14], [3666, 15],
]);

export function detectPyc(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes.length >= 4 && bytes[2] === 13 && bytes[3] === 10
    && minorVersions.has(bytes[0] | (bytes[1] << 8));
}

function region(name: string, start: number, end: number, colorIndex: ColorIndex,
  category: ByteRegion['category'], summary: string): ByteRegion {
  return { id: `pyc-${start}`, name, start, end, colorIndex, category, summary };
}

class MarshalIssue extends Error {
  constructor(readonly code: string, message: string, readonly offset: number) {
    super(message);
  }
}

const singletons: Record<string, string> = {
  N: 'None', F: 'False', T: 'True', S: 'StopIteration', '.': 'Ellipsis',
};
const collections: Record<string, string> = {
  '(': 'tuple', ')': 'tuple', '[': 'list', '<': 'set', '>': 'frozenset',
};

class MarshalReader {
  pos = 16;
  private count = 0;
  private refs: { tag: string; node: ByteRegion }[] = [];
  private decoder = new TextDecoder();

  constructor(private bytes: Uint8Array, private view: DataView, private minor: number) {}

  private take(size: number): number {
    const start = this.pos;
    if (start + size > this.bytes.length) {
      throw new MarshalIssue('SHORT_MARSHAL', `Need ${size} bytes, found ${this.bytes.length - start}.`, start);
    }
    this.pos += size;
    return start;
  }

  private integer(): number {
    return this.view.getInt32(this.take(4), true);
  }

  private size(): number {
    const n = this.integer();
    if (n < 0) throw new MarshalIssue('BAD_LENGTH', 'Negative marshal length.', this.pos - 4);
    return n;
  }

  private text(size: number): string {
    const offset = this.take(size);
    return this.decoder.decode(this.bytes.subarray(offset, offset + Math.min(96, size)))
      + (size > 96 ? '…' : '');
  }

  read(name: string, nodes: ByteRegion[], depth = 0, expected = ''): ByteRegion {
    const start = this.pos;
    if (++this.count > 4096 || depth > 48) {
      throw new MarshalIssue('INSPECTION_LIMIT', 'Marshal inspection reached its object or depth limit.', start);
    }
    const raw = this.bytes[this.take(1)];
    let tag = String.fromCharCode(raw & 0x7f);
    const node = region(name, start, start, 5, 'payload', 'Incomplete marshal value');
    nodes.push(node);
    const refIndex = this.refs.length;
    if (raw & 0x80) this.refs.push({ tag, node });

    try {
      if (tag === 'r') {
        const index = this.integer();
        if (index < 0 || index >= refIndex) {
          throw new MarshalIssue('BAD_REFERENCE', `Unknown marshal reference #${index}.`, start);
        }
        const ref = this.refs[index];
        node.summary = `#${index} → ${hexOffset(ref.node.start)} · ${ref.node.summary.slice(0, 110)}`;
        tag = ref.tag;
      } else if (tag === 'c') {
        node.category = 'code';
        node.colorIndex = 4;
        this.codeObject(node, depth);
      } else if (collections[tag] || tag === ':') {
        const count = tag === ':' ? 3 : tag === ')' ? this.bytes[this.take(1)] : this.size();
        node.summary = `${collections[tag] ?? 'slice'} · ${count} items`;
        node.children = [];
        for (let i = 0; i < count; i++) this.read(`[${i}]`, node.children, depth + 1);
      } else if ('satuAzZ'.includes(tag)) {
        const size = 'zZ'.includes(tag) ? this.bytes[this.take(1)] : this.size();
        if (tag === 's') {
          const at = this.take(size);
          const preview = Array.from(this.bytes.subarray(at, at + Math.min(12, size)), hex2).join(' ');
          node.summary = `${size} B${preview ? ' · ' + preview : ''}${size > 12 ? ' …' : ''}`;
          if (size) node.fields = [{ key: 'Bytes', value: preview, offset: at, length: size }];
        } else {
          node.summary = this.text(size);
        }
      } else if (singletons[tag]) {
        node.summary = singletons[tag];
      } else if (tag === 'i') {
        node.summary = String(this.integer());
      } else if (tag === 'I') {
        node.summary = String(this.view.getBigInt64(this.take(8), true));
      } else if (tag === 'l') {
        const digits = this.integer();
        this.take(2 * Math.abs(digits));
        node.summary = `Integer · ${Math.abs(digits)} base-32768 digits`;
      } else if ('gyfx'.includes(tag)) {
        const component = () => 'gy'.includes(tag)
          ? String(this.view.getFloat64(this.take(8), true))
          : this.text(this.bytes[this.take(1)]);
        node.summary = component();
        if ('yx'.includes(tag)) node.summary += ` + (${component()})j`;
      } else {
        throw new MarshalIssue('MARSHAL_TAG', `Unsupported marshal tag 0x${hex2(raw)}.`, start);
      }
      if (expected && !expected.includes(tag)) {
        throw new MarshalIssue('FIELD_TYPE', `Unexpected marshal type for ${name}.`, start);
      }
      return node;
    } finally {
      node.end = this.pos - 1;
    }
  }

  private codeObject(node: ByteRegion, depth: number) {
    const children: ByteRegion[] = [];
    node.children = children;
    node.summary = 'Code object';
    const scalar = (key: string) => {
      const start = this.pos;
      const n = this.integer();
      children.push(region(key, start, this.pos - 1, 3, 'metadata',
        key === 'co_flags' ? hexOffset(n) : String(n)));
    };
    const field = (key: string, tags: string) => this.read(key, children, depth + 1, tags);

    scalar('co_argcount');
    if (this.minor >= 8) scalar('co_posonlyargcount');
    scalar('co_kwonlyargcount');
    if (this.minor < 11) scalar('co_nlocals');
    scalar('co_stacksize');
    scalar('co_flags');
    const bytecode = field('co_code', 's');
    bytecode.category = 'code';
    bytecode.colorIndex = 4;
    field('co_consts', '()');
    field('co_names', '()');
    if (this.minor >= 11) {
      field('co_localsplusnames', '()');
      field('co_localspluskinds', 's');
    } else {
      field('co_varnames', '()');
      field('co_freevars', '()');
      field('co_cellvars', '()');
    }
    field('co_filename', 'atuAzZ');
    const name = field('co_name', 'atuAzZ');
    node.summary = `Code object · ${name.summary}`;
    if (this.minor >= 11) field('co_qualname', 'atuAzZ');
    scalar('co_firstlineno');
    field(this.minor >= 10 ? 'co_linetable' : 'co_lnotab', 's');
    if (this.minor >= 11) field('co_exceptiontable', 's');
  }
}

export function parsePyc(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const last = bytes.length - 1;
  const magic = bytes.length >= 2 ? view.getUint16(0, true) : 0;
  const minor = detectPyc(bytes) ? minorVersions.get(magic) : undefined;
  const version = minor ? `CPython 3.${minor}` : 'Unrecognized magic';
  let mode = 'Incomplete header';

  function issue(code: string, message: string, start: number, end: number,
    severity: FormatDiagnostic['severity'] = 'error') {
    diagnostics.push({ code, message, severity, ...(last >= 0 && {
      start: Math.min(start, last), end: Math.min(end, last),
    }) });
  }

  function header(name: string, start: number, size: number, value: string, color: ColorIndex) {
    if (start > last) return;
    regions.push(region(name, start, Math.min(last, start + size - 1), color, 'header',
      start + size > bytes.length ? 'Truncated field' : value));
  }

  header('Version magic', 0, 4, `${version} · ${magic}`, 1);
  if (last < 15) issue('SHORT_HEADER', 'PEP 552 requires a 16-byte header.', 0, last);
  if (last >= 3 && !minor) issue('UNKNOWN_MAGIC', 'Unrecognized CPython cache signature.', 0, 3);

  const flags = last >= 7 ? view.getUint32(4, true) : 0;
  if (last >= 7) {
    mode = flags & 1 ? (flags & 2 ? 'Checked hash' : 'Unchecked hash') : 'Timestamp';
    if (flags >>> 2) issue('RESERVED_FLAGS', 'Reserved cache flag bits are set.', 4, 7);
    if ((flags & 3) === 2) issue('UNUSED_CHECK_BIT', 'Check-source bit set in timestamp mode.', 4, 7, 'warning');
  }
  header('Cache flags', 4, 4, `${hexOffset(flags, 8)} · ${mode}`, 2);
  if (flags & 1) {
    header('Source hash', 8, 8, Array.from(bytes.subarray(8, 16), hex2).join(''), 3);
  } else {
    const mtime = last >= 11 ? view.getUint32(8, true) : 0;
    header('Source mtime', 8, 4, `${mtime} · ${new Date(mtime * 1000).toISOString()}`, 3);
    header('Source size', 12, 4, last >= 15 ? `${view.getUint32(12, true)} B` : '', 6);
  }

  if (minor && last >= 15) {
    const reader = new MarshalReader(bytes, view, minor);
    if (last >= 16 && (bytes[16] & 0x7f) !== 0x63) {
      issue('EXPECTED_CODE', 'The module payload must start with a marshal code object.', 16, 16);
      regions.push(region('Marshal payload', 16, last, 5, 'payload', 'Unexpected root type'));
    } else {
      try {
        reader.read('Module code object', regions);
        if (reader.pos <= last) {
          issue('TRAILING_BYTES', 'Bytes follow the complete module code object.', reader.pos, last, 'warning');
          regions.push(region('Appended bytes', reader.pos, last, 8, 'trailer', `${last - reader.pos + 1} B`));
        }
      } catch (err) {
        if (!(err instanceof MarshalIssue)) throw err;
        issue(err.code, err.message, err.offset, err.offset, err.code === 'INSPECTION_LIMIT' ? 'warning' : 'error');
        if (reader.pos <= last) {
          regions.push(region('Unparsed bytes', reader.pos, last, 8, 'payload', err.message));
        }
      }
    }
  }
  return {
    formatId: 'pyc', formatName: 'Python Bytecode', summary: `${version} · ${mode}`,
    regions, diagnostics,
    bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
