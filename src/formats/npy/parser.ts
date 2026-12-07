import type { ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';

const MAGIC = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59];
const MAX_SAFE = BigInt(Number.MAX_SAFE_INTEGER);
const MAX_HEADER = 4 * 1024 * 1024;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const previewDecoder = new TextDecoder();

export function detectNpy(bytes: Uint8Array, _fileName?: string): boolean {
  return MAGIC.every((byte, index) => bytes[index] === byte);
}

interface Span {
  start: number;
  end: number;
}

interface Literal extends Span {
  kind: 'string' | 'integer' | 'bool' | 'tuple' | 'list';
  value: string;
  items: Literal[];
}

class HeaderError extends Error {
  constructor(message: string, readonly offset: number) {
    super(message);
  }
}

function latin1(bytes: Uint8Array): string {
  let text = '';
  for (let at = 0; at < bytes.length; at += 4096) {
    text += String.fromCharCode(...bytes.subarray(at, at + 4096));
  }
  return text;
}

// Read only the literal grammar used by dtype descriptors, shapes and flags.
// Cursors are file byte offsets, including when a v3 field name contains UTF-8.
class HeaderReader {
  pos: number;
  private nodes = 0;

  constructor(private bytes: Uint8Array, start: number, private limit: number, private major: number) {
    this.pos = start;
  }

  private fail(message: string): never {
    throw new HeaderError(message, this.pos);
  }

  private spaces() {
    while (this.pos < this.limit && [9, 10, 12, 13, 32].includes(this.bytes[this.pos])) this.pos++;
  }

  private take(char: string): boolean {
    this.spaces();
    if (this.pos >= this.limit || this.bytes[this.pos] !== char.charCodeAt(0)) return false;
    this.pos++;
    return true;
  }

  private need(char: string) {
    if (!this.take(char)) this.fail(`Expected ${char} in the header dictionary.`);
  }

  private quoted(): string {
    const quote = this.bytes[this.pos++];
    let value = '';
    let run = this.pos;
    while (this.pos < this.limit) {
      const byte = this.bytes[this.pos++];
      if (byte === 10 || byte === 13) this.fail('Unexpected newline in a header string.');
      if (byte !== quote && byte !== 92) continue;
      const raw = this.bytes.subarray(run, this.pos - 1);
      try {
        value += this.major === 3 ? utf8.decode(raw) : latin1(raw);
      } catch {
        throw new HeaderError('Invalid UTF-8 in the v3 header.', run);
      }
      if (byte === quote) return value;
      if (this.pos >= this.limit) break;
      const escaped = String.fromCharCode(this.bytes[this.pos++]);
      const escapes: Record<string, string> = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', a: '\x07' };
      if ('xuU'.includes(escaped)) {
        const size = escaped === 'x' ? 2 : escaped === 'u' ? 4 : 8;
        const digits = latin1(this.bytes.subarray(this.pos, Math.min(this.pos + size, this.limit)));
        const point = Number.parseInt(digits, 16);
        if (digits.length !== size || /[^0-9a-f]/i.test(digits) || point > 0x10ffff) {
          this.fail('Invalid character escape in header string.');
        }
        this.pos += size;
        value += String.fromCodePoint(point);
      } else if (/[0-7]/.test(escaped)) {
        let octal = escaped;
        while (octal.length < 3 && this.pos < this.limit && this.bytes[this.pos] >= 48 && this.bytes[this.pos] <= 55) {
          octal += String.fromCharCode(this.bytes[this.pos++]);
        }
        value += String.fromCharCode(Number.parseInt(octal, 8));
      } else {
        value += escapes[escaped] ?? (['"', "'", '\\'].includes(escaped) ? escaped : '\\' + escaped);
      }
      run = this.pos;
    }
    return this.fail('Unterminated header string.');
  }

  private literal(depth: number): Literal {
    this.spaces();
    const start = this.pos;
    if (depth > 24 || ++this.nodes > 65536) this.fail('Header literal exceeds the inspection limit.');
    if (start >= this.limit) this.fail('Missing header value.');
    let char = String.fromCharCode(this.bytes[start]);
    if ((char === 'u' || char === 'U') && this.pos + 1 < this.limit &&
      (this.bytes[this.pos + 1] === 34 || this.bytes[this.pos + 1] === 39)) {
      char = String.fromCharCode(this.bytes[++this.pos]);
    }
    let value = '';
    let kind: Literal['kind'];
    const items: Literal[] = [];
    if (char === '"' || char === "'") {
      kind = 'string';
      value = this.quoted();
    } else if (char === '(' || char === '[') {
      this.pos++;
      kind = char === '(' ? 'tuple' : 'list';
      const close = char === '(' ? ')' : ']';
      if (!this.take(close)) {
        do {
          items.push(this.literal(depth + 1));
          if (this.take(close)) {
            if (kind === 'tuple' && items.length === 1) this.fail('A one-axis tuple needs a trailing comma.');
            break;
          }
          this.need(',');
        } while (!this.take(close));
      }
    } else {
      while (this.pos < this.limit && /[\w+-]/.test(String.fromCharCode(this.bytes[this.pos]))) this.pos++;
      if (this.pos - start > 80) this.fail('Header integer or token exceeds the inspection limit.');
      value = latin1(this.bytes.subarray(start, this.pos));
      if (value === 'True' || value === 'False') kind = 'bool';
      else if (/^[+]?(?:0+|[1-9]\d*)L?$/.test(value)) kind = 'integer';
      else throw new HeaderError('Expected a string, sequence, boolean or non-negative integer.', start);
    }
    return { start, end: this.pos - 1, value, kind, items };
  }

  dictionary(): Map<string, Literal> {
    const fields = new Map<string, Literal>();
    this.need('{');
    if (!this.take('}')) {
      do {
        const key = this.literal(0);
        if (key.kind !== 'string' || fields.has(key.value)) {
          throw new HeaderError('Invalid or duplicate header key.', key.start);
        }
        this.need(':');
        fields.set(key.value, this.literal(0));
        if (this.take('}')) break;
        this.need(',');
      } while (!this.take('}'));
    }
    this.spaces();
    if (this.pos !== this.limit) this.fail('Unexpected bytes after the header dictionary.');
    return fields;
  }
}

interface Dtype {
  kind: string;
  little: boolean;
  size: bigint;
  object: boolean;
}

function dimensions(node: Literal): bigint[] {
  if (node.kind !== 'tuple' || node.items.length > 64 || node.items.some(i => i.kind !== 'integer')) {
    throw new HeaderError('Expected a shape tuple with up to 64 non-negative dimensions.', node.start);
  }
  return node.items.map(i => BigInt(i.value.replace(/L$/, '')));
}

const product = (values: bigint[]) => values.reduce((a, b) => a * b, 1n);
const nativeLittle = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function readDtype(node: Literal): Dtype {
  if (node.kind === 'list') {
    let size = 0n;
    let object = false;
    for (const field of node.items) {
      if (field.kind !== 'tuple' || (field.items.length !== 2 && field.items.length !== 3)) {
        throw new HeaderError('Malformed structured dtype field.', field.start);
      }
      const [name, descriptor, subshape] = field.items;
      const titled = name.kind === 'tuple' && name.items.length === 2 && name.items.every(i => i.kind === 'string');
      if (name.kind !== 'string' && !titled) throw new HeaderError('Invalid record field name.', name.start);
      const nested = readDtype(descriptor);
      size += nested.size * (subshape ? product(dimensions(subshape)) : 1n);
      object ||= nested.object;
    }
    return { kind: 'record', size, little: false, object };
  }

  // Numeric widths are bytes. U is a count of UCS-4 code points, O is pickled.
  const value = ['object', 'object_'].includes(node.value) ? 'O' : node.value;
  const match = /^([<>=|]?)([biufcSUVOMma?])(\d*)(\[[0-9]*[a-zA-Z]+\])?$/.exec(value);
  if (node.kind !== 'string' || !match || match[3].length > 80) {
    throw new HeaderError('Unrecognized NumPy dtype descriptor.', node.start);
  }
  const [, order, kind, width, unit] = match;
  const size = BigInt(width || (kind === '?' ? 1 : 0)) * (kind === 'U' ? 4n : 1n);
  const widths: Record<string, number[]> = {
    b: [1], '?': [1], i: [1, 2, 4, 8], u: [1, 2, 4, 8], f: [2, 4, 8, 12, 16],
    c: [8, 16, 24, 32], m: [8], M: [8],
  };
  if ((widths[kind] && !widths[kind].includes(Number(size))) || (unit && kind !== 'm' && kind !== 'M')) {
    throw new HeaderError('Invalid dtype width or time unit.', node.start);
  }
  return { kind, size, little: order === '<' || (order !== '>' && nativeLittle), object: kind === 'O' };
}

export interface PickleOp extends Span {
  name: string;
  argument: string;
  risk?: string;
}

export interface NpyData {
  version?: string;
  descr?: string;
  fortran?: boolean;
  shape?: string[];
  dataStart?: number;
  expectedBytes?: string;
  preview?: { kind: string; size: number; little: boolean; count: number };
  object?: boolean;
  ops: PickleOp[];
}

export function tensorValue(view: DataView, offset: number, layout: NonNullable<NpyData['preview']>): string {
  const { kind, size, little } = layout;
  if (kind === '?' || kind === 'b') return view.getUint8(offset) ? 'True' : 'False';
  if ((kind === 'i' || kind === 'u') && size === 8) {
    return String(kind === 'i' ? view.getBigInt64(offset, little) : view.getBigUint64(offset, little));
  }
  if (kind === 'i' || kind === 'u') {
    if (size === 1) return String(kind === 'i' ? view.getInt8(offset) : view.getUint8(offset));
    if (size === 2) return String(kind === 'i' ? view.getInt16(offset, little) : view.getUint16(offset, little));
    return String(kind === 'i' ? view.getInt32(offset, little) : view.getUint32(offset, little));
  }
  if (kind === 'f') {
    if (size === 2) {
      const bits = view.getUint16(offset, little);
      const exponent = (bits >> 10) & 31;
      const fraction = bits & 1023;
      let value = exponent ? (1 + fraction / 1024) * 2 ** (exponent - 15) : fraction * 2 ** -24;
      if (exponent === 31) value = fraction ? NaN : Infinity;
      return String(bits & 0x8000 ? -value : value);
    }
    if (size === 4) return String(view.getFloat32(offset, little));
    if (size === 8) return String(view.getFloat64(offset, little));
  }
  if (kind === 'c' && (size === 8 || size === 16)) {
    const part = { ...layout, kind: 'f', size: size / 2 };
    const real = tensorValue(view, offset, part);
    const imag = tensorValue(view, offset + part.size, part);
    return `${real}${imag.startsWith('-') ? '' : '+'}${imag}j`;
  }
  const displayBytes = Math.min(size, kind === 'U' ? 64 : 16);
  let text = '';
  for (let i = 0; i < displayBytes; i++) {
    if (kind === 'U') {
      const point = view.getUint32(offset + i, little);
      text += String.fromCodePoint(point <= 0x10ffff ? point : 0xfffd);
      i += 3;
    } else {
      const byte = view.getUint8(offset + i);
      text += kind === 'S' || kind === 'a' ? String.fromCharCode(byte) : byte.toString(16).padStart(2, '0') + ' ';
    }
  }
  if (['U', 'S', 'a'].includes(kind)) text = JSON.stringify(text.replace(/\0+$/, ''));
  return text.trimEnd() + (displayBytes < size ? '…' : '');
}

type Operand = 'none' | 'u1' | 'u2' | 'u4' | 'i4' | 'f8' | 'frame' |
  'line' | 'pair' | 'blob1' | 'blob4' | 'blob8';

interface Instruction {
  name: string;
  operand: Operand;
}

// Index directly by the opcode byte. Each entry describes how to advance past
// its operand, even when that operand contains bytes identical to opcodes.
const instructions: Record<number, Instruction> = {};
function register(operand: Operand, names: Record<number, string>) {
  for (const [byte, name] of Object.entries(names)) {
    instructions[Number(byte)] = { name, operand };
  }
}

register('none', {
  0x28: 'MARK', 0x29: 'EMPTY_TUPLE', 0x2e: 'STOP', 0x30: 'POP', 0x31: 'POP_MARK', 0x32: 'DUP',
  0x4e: 'NONE', 0x51: 'BINPERSID', 0x52: 'REDUCE', 0x5d: 'EMPTY_LIST', 0x61: 'APPEND',
  0x62: 'BUILD', 0x64: 'DICT', 0x65: 'APPENDS', 0x6c: 'LIST', 0x6f: 'OBJ', 0x73: 'SETITEM',
  0x74: 'TUPLE', 0x75: 'SETITEMS', 0x7d: 'EMPTY_DICT', 0x81: 'NEWOBJ', 0x85: 'TUPLE1',
  0x86: 'TUPLE2', 0x87: 'TUPLE3', 0x88: 'NEWTRUE', 0x89: 'NEWFALSE', 0x8f: 'EMPTY_SET',
  0x90: 'ADDITEMS', 0x91: 'FROZENSET', 0x92: 'NEWOBJ_EX', 0x93: 'STACK_GLOBAL',
  0x94: 'MEMOIZE', 0x97: 'NEXT_BUFFER', 0x98: 'READONLY_BUFFER',
});
register('line', {
  0x46: 'FLOAT', 0x49: 'INT', 0x4c: 'LONG', 0x50: 'PERSID',
  0x53: 'STRING', 0x56: 'UNICODE', 0x67: 'GET', 0x70: 'PUT',
});
register('pair', { 0x63: 'GLOBAL', 0x69: 'INST' });
register('u1', { 0x4b: 'BININT1', 0x68: 'BINGET', 0x71: 'BINPUT', 0x80: 'PROTO', 0x82: 'EXT1' });
register('u2', { 0x4d: 'BININT2', 0x83: 'EXT2' });
register('u4', { 0x6a: 'LONG_BINGET', 0x72: 'LONG_BINPUT' });
register('i4', { 0x4a: 'BININT', 0x84: 'EXT4' });
register('f8', { 0x47: 'BINFLOAT' });
register('frame', { 0x95: 'FRAME' });
register('blob1', { 0x43: 'SHORT_BINBYTES', 0x55: 'SHORT_BINSTRING', 0x8a: 'LONG1', 0x8c: 'SHORT_BINUNICODE' });
register('blob4', { 0x42: 'BINBYTES', 0x54: 'BINSTRING', 0x58: 'BINUNICODE', 0x8b: 'LONG4' });
register('blob8', { 0x8d: 'BINUNICODE8', 0x8e: 'BINBYTES8', 0x96: 'BYTEARRAY8' });

const operandWidths = {
  u1: 1, u2: 2, u4: 4, i4: 4, f8: 8, frame: 8, blob1: 1, blob4: 4, blob8: 8,
} as const;

const risks: Record<string, string> = {
  GLOBAL: 'Resolves a Python global', STACK_GLOBAL: 'Resolves a Python global',
  REDUCE: 'Invokes a reconstruction callable', BUILD: 'Can invoke an object state hook',
  INST: 'Instantiates a Python class', OBJ: 'Instantiates a Python class',
  NEWOBJ: 'Calls a class constructor', NEWOBJ_EX: 'Calls a class constructor',
  EXT1: 'Resolves a registered extension', EXT2: 'Resolves a registered extension', EXT4: 'Resolves a registered extension',
  PERSID: 'Can invoke a persistent-load hook', BINPERSID: 'Can invoke a persistent-load hook',
};

function snippet(bytes: Uint8Array, start: number, stop: number): string {
  const text = previewDecoder.decode(bytes.subarray(start, Math.min(stop, start + 96)));
  return text + (stop - start > 96 ? '…' : '');
}

function scanPickle(bytes: Uint8Array, view: DataView, start: number, ops: PickleOp[], diagnostics: FormatDiagnostic[]) {
  let pos = start;
  let frameEnd = start;
  let previousString: string | undefined;
  let topString: string | undefined;
  const memo = new Map<number, string | undefined>();
  const reported = new Set<string>();

  function error(code: string, message: string, at: number, end = at) {
    diagnostics.push({ severity: 'error', code, message, start: at, end });
  }

  while (pos < bytes.length) {
    const begin = pos;
    if (ops.length >= 8192) {
      error('PICKLE_SCAN_LIMIT', 'Instruction inspection limit reached. Remaining pickle bytes are uninspected.', pos, bytes.length - 1);
      return;
    }
    const instruction = instructions[bytes[pos++]];
    if (!instruction) {
      error('UNKNOWN_PICKLE_OPCODE', 'Unknown pickle opcode. Disassembly stopped at this byte.', begin);
      return;
    }
    const { name, operand } = instruction;
    const limit = begin < frameEnd ? frameEnd : bytes.length;
    let argument = '';
    let number = 0;
    let loadedString: string | undefined;
    if (operand === 'line' || operand === 'pair') {
      const lines: string[] = [];
      for (let i = 0; i < (operand === 'pair' ? 2 : 1); i++) {
        const newline = bytes.subarray(pos, limit).indexOf(10);
        if (newline < 0) {
          error('TRUNCATED_PICKLE', `Missing newline in ${name} operand.`, begin, limit - 1);
          return;
        }
        lines.push(snippet(bytes, pos, pos + newline));
        pos += newline + 1;
      }
      argument = lines.join('.');
      if (name === 'GET' || name === 'PUT') number = Number(argument);
      if (name === 'UNICODE') loadedString = argument;
    } else if (operand !== 'none') {
      const width = operandWidths[operand];
      if (width > limit - pos) {
        error('TRUNCATED_PICKLE', `Incomplete ${name} operand.`, begin, limit - 1);
        return;
      }
      if (operand === 'f8') number = view.getFloat64(pos);
      else if (operand === 'i4') number = view.getInt32(pos, true);
      else if (width === 1) number = bytes[pos];
      else if (width === 2) number = view.getUint16(pos, true);
      else if (width === 4) number = view.getUint32(pos, true);
      else {
        const length = view.getBigUint64(pos, true);
        const remaining = limit - pos - 8;
        argument = String(length);
        if (length > BigInt(remaining)) {
          error('TRUNCATED_PICKLE', `${name} declares ${length} bytes beyond the available stream.`, begin, pos + 7);
          // A truncated frame still starts at a known instruction boundary.
          // Inspect its available prefix, keeping the declared length on screen.
          if (operand !== 'frame') return;
          number = remaining;
        } else {
          number = Number(length);
        }
      }
      pos += width;
      if (!argument) argument = String(number);
      if (operand === 'frame') {
        if (begin < frameEnd) {
          error('INVALID_PICKLE_FRAME', 'Nested pickle frame.', begin, pos - 1);
          return;
        }
        frameEnd = pos + number;
      } else if (operand.startsWith('blob')) {
        if (number > limit - pos) {
          error('TRUNCATED_PICKLE', `${name} declares ${number} bytes beyond its available operand.`, begin, limit - 1);
          return;
        }
        if (name.includes('UNICODE') || name.includes('STRING')) {
          loadedString = snippet(bytes, pos, pos + number);
          argument = JSON.stringify(loadedString);
        } else {
          argument = `${number} bytes`;
        }
        pos += number;
      }
    }
    if (name === 'PROTO' && number > 5) {
      error('UNSUPPORTED_PICKLE_PROTOCOL', `Unsupported pickle protocol ${number}.`, begin, pos - 1);
      return;
    }

    // Retain only known string operands for resolving STACK_GLOBAL. Invalidate
    // our partial stack after other operations so uncertain targets stay unknown.
    if (name === 'STACK_GLOBAL' && previousString !== undefined && topString !== undefined) {
      argument = previousString + '.' + topString;
    }
    if (name === 'MEMOIZE' || name === 'PUT' || name === 'BINPUT' || name === 'LONG_BINPUT') {
      memo.set(name === 'MEMOIZE' ? memo.size : number, topString);
    } else {
      if (name === 'BINGET' || name === 'LONG_BINGET' || name === 'GET') loadedString = memo.get(number);
      previousString = loadedString === undefined ? undefined : topString;
      topString = loadedString;
    }

    const risk = risks[name];
    ops.push({ start: begin, end: pos - 1, name, argument, risk });
    if (risk) {
      const dangerous = ['GLOBAL', 'STACK_GLOBAL', 'INST'].includes(name) &&
        /^(?:(?:posix|nt|os)\.(?:system|popen)|(?:builtins|__builtin__)\.(?:exec|eval|compile|__import__)|subprocess\.(?:Popen|run|call))$/.test(argument);
      const key = dangerous ? 'danger:' + argument : name;
      if (!reported.has(key)) {
        reported.add(key);
        diagnostics.push({
          severity: dangerous ? 'error' : 'warning',
          code: dangerous ? 'DANGEROUS_PICKLE_GLOBAL' : 'PICKLE_EXECUTION_OPCODE',
          message: `${name}${argument ? ' ' + argument : ''} — ${risk.toLowerCase()} during unpickling.`,
          start: begin, end: pos - 1,
        });
      }
    }
    if (name === 'STOP') {
      if (pos < bytes.length) diagnostics.push({
        severity: 'warning', code: 'TRAILING_PICKLE_BYTES', message: 'Bytes follow the pickle STOP instruction.',
        start: pos, end: bytes.length - 1,
      });
      return;
    }
  }
  const last = bytes.length - 1;
  error('TRUNCATED_PICKLE', 'Object payload ended before a pickle STOP instruction.', last);
}

export function parseNpy(bytes: Uint8Array): ParsedFile {
  const data: NpyData = { ops: [] };
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const last = bytes.length - 1;

  function report(code: string, message: string, at: number, end = at, severity: FormatDiagnostic['severity'] = 'error') {
    diagnostics.push({
      severity, code, message,
      ...(bytes.length ? { start: Math.min(at, last), end: Math.min(end, last) } : {}),
    });
  }
  function region(id: string, name: string, start: number, end: number, category: ByteRegion['category'],
    colorIndex: ByteRegion['colorIndex'], summary: string) {
    const r: ByteRegion = { id, name, start, end: Math.min(end, last), category, colorIndex, summary };
    if (r.start <= r.end) regions.push(r);
    return r;
  }
  function finish(summary: string): ParsedFile {
    return {
      formatId: 'npy', formatName: 'NumPy Array', summary, regions, diagnostics, data,
      bloat: regions.map(r => ({
        label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
      })),
    };
  }

  region('magic', 'NPY signature', 0, 5, 'header', 1, '93 4E 55 4D 50 59');
  if (!detectNpy(bytes)) {
    const mismatch = MAGIC.findIndex((byte, i) => bytes[i] !== byte);
    report(bytes.length <= mismatch ? 'TRUNCATED_HEADER' : 'INVALID_MAGIC', 'Expected the six-byte NumPy signature.', mismatch);
    return finish('Missing or invalid NumPy signature.');
  }
  data.version = bytes.length >= 8 ? `${bytes[6]}.${bytes[7]}` : undefined;
  region('version', 'Version', 6, 7, 'header', 2, data.version ?? 'Incomplete version');
  if (!data.version) {
    report('TRUNCATED_HEADER', 'Missing NPY version bytes.', 6, 7);
    return finish('Incomplete NumPy preamble.');
  }
  if (!['1.0', '2.0', '3.0'].includes(data.version)) {
    report('UNSUPPORTED_VERSION', `Unrecognized NPY version ${data.version}.`, 6, 7);
    return finish('Unsupported NumPy file version.');
  }
  const major = bytes[6];
  const headerStart = major === 1 ? 10 : 12;
  const length = region('length', 'Header length', 8, headerStart - 1, 'header', 3, 'Little-endian byte count');
  if (bytes.length < headerStart) {
    report('TRUNCATED_HEADER', 'Incomplete header length field.', 8, headerStart - 1);
    return finish('Incomplete NumPy preamble.');
  }
  const headerLength = major === 1 ? view.getUint16(8, true) : view.getUint32(8, true);
  length.summary = `${headerLength} bytes`;
  const dataStart = headerStart + headerLength;
  data.dataStart = dataStart;
  const header = region('header', 'Array dictionary', headerStart, dataStart - 1, 'metadata', 4,
    major === 3 ? 'UTF-8 Python literal' : 'Latin-1 Python literal');
  if (!headerLength || dataStart > bytes.length || headerLength > MAX_HEADER) {
    if (!headerLength) report('INVALID_HEADER', 'The dictionary has zero length.', 8, headerStart - 1);
    else if (dataStart > bytes.length) report('TRUNCATED_HEADER', `Header declares ${headerLength} bytes.`, 8, headerStart - 1);
    else report('HEADER_LIMIT', 'Header exceeds the 4 MiB inspection limit.', 8, headerStart - 1);
    return finish('NumPy dictionary unavailable.');
  }
  if (bytes[dataStart - 1] !== 10) report('HEADER_NEWLINE', 'Missing final header newline.', dataStart - 1, dataStart - 1, 'warning');
  // Older writers used 16-byte alignment. Modern NumPy uses 64.
  if (dataStart % 16) report('HEADER_ALIGNMENT', 'Payload offset is not 16-byte aligned.', 8, headerStart - 1, 'warning');

  let dtype: Dtype;
  let shape: bigint[];
  let shapeNode: Literal;
  try {
    const fields = new HeaderReader(bytes, headerStart, dataStart, major).dictionary();
    const descriptor = fields.get('descr');
    const order = fields.get('fortran_order');
    const dims = fields.get('shape');
    if (!descriptor || !order || !dims || fields.size !== 3) {
      throw new HeaderError('Expected the keys descr, fortran_order and shape.', headerStart);
    }
    if (order.kind !== 'bool') throw new HeaderError('fortran_order must be True or False.', order.start);
    dtype = readDtype(descriptor);
    shape = dimensions(dims);
    shapeNode = dims;
    data.descr = descriptor.kind === 'list' ? `record (${descriptor.items.length} fields)` : descriptor.value;
    data.fortran = order.value === 'True';
    data.object = dtype.object;
    data.shape = shape.map(String);
    header.fields = [
      { key: 'descr', value: data.descr, offset: descriptor.start, length: descriptor.end - descriptor.start + 1 },
      { key: 'fortran_order', value: order.value, offset: order.start, length: order.end - order.start + 1 },
      { key: 'shape', value: `(${shape.join(', ')}${shape.length === 1 ? ',' : ''})`, offset: dims.start, length: dims.end - dims.start + 1 },
    ];
    if (dtype.object) report('OBJECT_PICKLE', 'Object dtype requires allow_pickle=True in NumPy. Loading an untrusted pickle can execute Python code.',
      descriptor.start, descriptor.end, 'warning');
  } catch (err) {
    report('INVALID_HEADER', err instanceof Error ? err.message : 'Malformed header literal.',
      Math.min(err instanceof HeaderError ? err.offset : headerStart, dataStart - 1));
    region('payload', 'Uninterpreted payload', dataStart, last, 'payload', 6, 'Array layout unavailable');
    return finish('Invalid or unsupported NumPy dictionary.');
  }

  const count = product(shape);
  const expected = count * dtype.size;
  const available = bytes.length - dataStart;
  const overflow = count > MAX_SAFE || shape.some(d => d > MAX_SAFE) || (!dtype.object && expected > MAX_SAFE);
  if (overflow) report('SHAPE_OVERFLOW', 'Array dimensions or byte extent exceed the safe integer range.',
    shapeNode.start, shapeNode.end);
  if (dtype.object) {
    region('pickle', 'Embedded pickle', dataStart, last, 'code', 7, 'Python object reconstruction instructions');
    scanPickle(bytes, view, dataStart, data.ops, diagnostics);
  } else {
    data.expectedBytes = String(expected);
    const stored = expected > BigInt(available) ? available : Number(expected);
    region('payload', 'Tensor storage', dataStart, dataStart + stored - 1, 'payload', 5,
      `${count} elements × ${dtype.size} bytes`);
    if (expected > BigInt(available)) {
      report('TRUNCATED_TENSOR', `Shape and dtype require ${expected} bytes. Found ${available}.`,
        available ? dataStart : shapeNode.start, available ? last : shapeNode.end);
      if (!overflow && expected > 0xffffffffn) report('SIZE_OVERFLOW_32', 'Declared tensor byte count exceeds a 32-bit unsigned length.',
        shapeNode.start, shapeNode.end, 'warning');
    } else if (available > stored) {
      region('trailer', 'Trailing bytes', dataStart + stored, last, 'trailer', 8, 'Beyond the declared tensor');
      report('TRAILING_BYTES', 'Bytes follow the declared tensor.', dataStart + stored, last, 'warning');
    }
    if (!overflow && dtype.size > 0n && dtype.size <= MAX_SAFE) {
      const size = Number(dtype.size);
      data.preview = { kind: dtype.kind, little: dtype.little, size, count: Math.floor(stored / size) };
    }
  }
  return finish(`NPY ${data.version} · ${data.descr} · ${data.shape.length ? data.shape.join(' × ') : 'scalar'} · ${data.fortran ? 'Fortran' : 'C'} order`);
}
