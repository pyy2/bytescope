import type { ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';

type OperandKind =
  | 'none'
  | 'bytearray8'
  | 'bytes1'
  | 'bytes4'
  | 'bytes8'
  | 'decimalnl_long'
  | 'decimalnl_short'
  | 'float8'
  | 'floatnl'
  | 'int4'
  | 'long1'
  | 'long4'
  | 'string1'
  | 'string4'
  | 'stringnl'
  | 'stringnl_noescape'
  | 'stringnl_noescape_pair'
  | 'uint1'
  | 'uint2'
  | 'uint4'
  | 'uint8'
  | 'unicodestring1'
  | 'unicodestring4'
  | 'unicodestring8'
  | 'unicodestringnl';

interface Opcode {
  name: string;
  protocol: number;
  operand: OperandKind;
}

// Wire values and operand encodings follow the CPython pickletools opcode table.
const opcodes = new Map<number, Opcode>();
function define(code: number, name: string, protocol: number, operand: OperandKind = 'none') {
  opcodes.set(code, { name, protocol, operand });
}

define(0x28, 'MARK', 0);
define(0x29, 'EMPTY_TUPLE', 1);
define(0x2e, 'STOP', 0);
define(0x30, 'POP', 0);
define(0x31, 'POP_MARK', 1);
define(0x32, 'DUP', 0);
define(0x42, 'BINBYTES', 3, 'bytes4');
define(0x43, 'SHORT_BINBYTES', 3, 'bytes1');
define(0x46, 'FLOAT', 0, 'floatnl');
define(0x47, 'BINFLOAT', 1, 'float8');
define(0x49, 'INT', 0, 'decimalnl_short');
define(0x4a, 'BININT', 1, 'int4');
define(0x4b, 'BININT1', 1, 'uint1');
define(0x4c, 'LONG', 0, 'decimalnl_long');
define(0x4d, 'BININT2', 1, 'uint2');
define(0x4e, 'NONE', 0);
define(0x50, 'PERSID', 0, 'stringnl_noescape');
define(0x51, 'BINPERSID', 1);
define(0x52, 'REDUCE', 0);
define(0x53, 'STRING', 0, 'stringnl');
define(0x54, 'BINSTRING', 1, 'string4');
define(0x55, 'SHORT_BINSTRING', 1, 'string1');
define(0x56, 'UNICODE', 0, 'unicodestringnl');
define(0x58, 'BINUNICODE', 1, 'unicodestring4');
define(0x5d, 'EMPTY_LIST', 1);
define(0x61, 'APPEND', 0);
define(0x62, 'BUILD', 0);
define(0x63, 'GLOBAL', 0, 'stringnl_noescape_pair');
define(0x64, 'DICT', 0);
define(0x65, 'APPENDS', 1);
define(0x67, 'GET', 0, 'decimalnl_short');
define(0x68, 'BINGET', 1, 'uint1');
define(0x69, 'INST', 0, 'stringnl_noescape_pair');
define(0x6a, 'LONG_BINGET', 1, 'uint4');
define(0x6c, 'LIST', 0);
define(0x6f, 'OBJ', 1);
define(0x70, 'PUT', 0, 'decimalnl_short');
define(0x71, 'BINPUT', 1, 'uint1');
define(0x72, 'LONG_BINPUT', 1, 'uint4');
define(0x73, 'SETITEM', 0);
define(0x74, 'TUPLE', 0);
define(0x75, 'SETITEMS', 1);
define(0x7d, 'EMPTY_DICT', 1);
define(0x80, 'PROTO', 2, 'uint1');
define(0x81, 'NEWOBJ', 2);
define(0x82, 'EXT1', 2, 'uint1');
define(0x83, 'EXT2', 2, 'uint2');
define(0x84, 'EXT4', 2, 'int4');
define(0x85, 'TUPLE1', 2);
define(0x86, 'TUPLE2', 2);
define(0x87, 'TUPLE3', 2);
define(0x88, 'NEWTRUE', 2);
define(0x89, 'NEWFALSE', 2);
define(0x8a, 'LONG1', 2, 'long1');
define(0x8b, 'LONG4', 2, 'long4');
define(0x8c, 'SHORT_BINUNICODE', 4, 'unicodestring1');
define(0x8d, 'BINUNICODE8', 4, 'unicodestring8');
define(0x8e, 'BINBYTES8', 4, 'bytes8');
define(0x8f, 'EMPTY_SET', 4);
define(0x90, 'ADDITEMS', 4);
define(0x91, 'FROZENSET', 4);
define(0x92, 'NEWOBJ_EX', 4);
define(0x93, 'STACK_GLOBAL', 4);
define(0x94, 'MEMOIZE', 4);
define(0x95, 'FRAME', 4, 'uint8');
define(0x96, 'BYTEARRAY8', 5, 'bytearray8');
define(0x97, 'NEXT_BUFFER', 5);
define(0x98, 'READONLY_BUFFER', 5);

const PREVIEW_BYTES = 256;
const TRACE_LIMIT = 24_000;
const MAX_VM_SLOTS = 128_000;
const MAX_FINDINGS_PER_CODE = 128;

class PickleFault extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function invalid(message: string): never {
  throw new PickleFault('INVALID_OPERAND', message);
}

class Reader {
  readonly view: DataView;
  pos = 0;
  limit: number;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    this.limit = bytes.length;
  }

  take(count: number): number {
    const start = this.pos;
    if (count < 0) invalid('Negative operand length.');
    if (count > this.limit - start) {
      this.pos = this.limit;
      if (this.limit < this.bytes.length) {
        throw new PickleFault('FRAME_BOUNDARY', 'Operand crosses the end of its FRAME.');
      }
      throw new PickleFault('TRUNCATED_OPERAND', 'Operand extends past the end of the file.');
    }
    this.pos += count;
    return start;
  }

  uint(width: number): number {
    const at = this.take(width);
    switch (width) {
      case 1: return this.bytes[at];
      case 2: return this.view.getUint16(at, true);
      case 4: return this.view.getUint32(at, true);
      default: {
        const n = this.view.getBigUint64(at, true);
        if (n > BigInt(Number.MAX_SAFE_INTEGER)) invalid(`Length ${n} exceeds the addressable input.`);
        return Number(n);
      }
    }
  }

  line(): Uint8Array {
    const start = this.pos;
    while (this.pos < this.limit && this.bytes[this.pos] !== 10) this.pos++;
    this.take(1);
    return this.bytes.subarray(start, this.pos - 1);
  }
}

interface Operand {
  display: string;
  numeric?: number;
  text?: string;
  global?: string;
}

function preview(bytes: Uint8Array, unicode: boolean): string {
  const head = bytes.subarray(0, PREVIEW_BYTES);
  if (!unicode) return String.fromCharCode(...head) + (bytes.length > head.length ? '…' : '');

  // Pickle permits UTF-8 encoded lone surrogates (Python's surrogatepass).
  // Validate the entire operand, retaining only a short preview for the trace.
  let text = '';
  let i = 0;
  while (i < bytes.length) {
    const start = i;
    let point = bytes[i++];
    if (point >= 0x80) {
      if (point < 0xc2 || point > 0xf4) invalid('Invalid UTF-8 leading byte.');
      const extra = point < 0xe0 ? 1 : point < 0xf0 ? 2 : 3;
      point &= 0x7f >> (extra + 1);
      if (i + extra > bytes.length) invalid('Incomplete UTF-8 character.');
      for (let j = 0; j < extra; j++) {
        const next = bytes[i++];
        if ((next & 0xc0) !== 0x80) invalid('Invalid UTF-8 continuation byte.');
        point = (point << 6) | (next & 0x3f);
      }
      if ((extra === 2 && point < 0x800) || (extra === 3 && point < 0x10000) || point > 0x10ffff) {
        invalid('Invalid UTF-8 code point.');
      }
    }
    if (start < PREVIEW_BYTES) text += String.fromCodePoint(point);
  }
  return text + (bytes.length > head.length ? '…' : '');
}

function stringOperand(text: string): Operand {
  return { display: JSON.stringify(text), text };
}

// Protocol 0 UNICODE uses raw-unicode-escape. Only the final backslash in an
// odd-length run introduces a Unicode escape. STRING uses Python byte escapes.
function legacyString(line: Uint8Array, unicode: boolean): Operand {
  if (!unicode) {
    if (line.length < 2 || ![34, 39].includes(line[0]) || line.at(-1) !== line[0]) {
      invalid('STRING requires a quoted byte string.');
    }
    line = line.subarray(1, -1);
  }
  const escapes: Record<string, string> = {
    n: '\n', r: '\r', t: '\t', a: '\x07', b: '\b', f: '\f', v: '\v',
    '\\': '\\', '"': '"', "'": "'",
  };
  let result = '';
  let i = 0;
  while (i < line.length && result.length < PREVIEW_BYTES) {
    const char = String.fromCharCode(line[i++]);
    if (char !== '\\' || i === line.length) {
      result += char;
      continue;
    }
    const escape = String.fromCharCode(line[i++]);
    if (unicode && escape === '\\') {
      result += '\\\\';
    } else if ((unicode && (escape === 'u' || escape === 'U')) || (!unicode && escape === 'x')) {
      const count = escape === 'U' ? 8 : escape === 'u' ? 4 : 2;
      const digits = String.fromCharCode(...line.subarray(i, i + count));
      const point = parseInt(digits, 16);
      if (digits.length !== count || !/^[\da-f]+$/i.test(digits) || point > 0x10ffff) {
        invalid('Malformed character escape.');
      }
      result += String.fromCodePoint(point);
      i += count;
    } else if (!unicode && /^[0-7]$/.test(escape)) {
      let octal = escape;
      while (octal.length < 3 && line[i] >= 48 && line[i] <= 55) {
        octal += String.fromCharCode(line[i++]);
      }
      result += String.fromCharCode(parseInt(octal, 8) & 255);
    } else {
      result += (!unicode && escapes[escape]) || '\\' + escape;
    }
  }
  return stringOperand(result + (i < line.length ? '…' : ''));
}

function sizedOperand(reader: Reader, kind: OperandKind): Operand {
  const width = Number(kind.at(-1));
  const signed = kind === 'long4' || kind === 'string4';
  const size = signed ? reader.view.getInt32(reader.take(4), true) : reader.uint(width);
  const start = reader.take(size);
  const payload = reader.bytes.subarray(start, start + size);
  if (kind.startsWith('long')) {
    if (size > 64) return { display: `integer (${size} bytes)` };
    let n = size && payload[size - 1] >= 128 ? -1n : 0n;
    for (let i = size - 1; i >= 0; i--) n = (n << 8n) | BigInt(payload[i]);
    return { display: String(n) };
  }
  if (kind.startsWith('unicode') || kind.startsWith('string')) {
    return stringOperand(preview(payload, kind.startsWith('unicode')));
  }
  const hex = Array.from(payload.subarray(0, 12), b => b.toString(16).padStart(2, '0')).join(' ');
  const label = kind === 'bytearray8' ? 'bytearray' : 'bytes';
  return { display: `${label}[${size}] ${hex}${size > 12 ? ' …' : ''}`.trimEnd() };
}

function readOperand(reader: Reader, op: Opcode): Operand {
  switch (op.operand) {
    case 'none': return { display: '' };
    case 'int4': {
      const numeric = reader.view.getInt32(reader.take(4), true);
      return { numeric, display: String(numeric) };
    }
    case 'uint1': case 'uint2': case 'uint4': case 'uint8': {
      const numeric = reader.uint(Number(op.operand.at(-1)));
      return { numeric, display: String(numeric) };
    }
    case 'float8':
      return { display: String(reader.view.getFloat64(reader.take(8), false)) };
    case 'stringnl_noescape_pair': {
      const module = preview(reader.line(), true);
      const name = preview(reader.line(), true);
      if (!module || !name) invalid('Expected a module and a global name.');
      return { display: `${module}.${name}`, global: `${module}.${name}` };
    }
    case 'stringnl_noescape':
      return { display: preview(reader.line(), false) };
    case 'unicodestringnl': case 'stringnl':
      return legacyString(reader.line(), op.operand === 'unicodestringnl');
    case 'decimalnl_short': case 'decimalnl_long': case 'floatnl': {
      const line = reader.line();
      const value = preview(line, false);
      if (op.name === 'GET' || op.name === 'PUT') {
        const numeric = Number(value);
        if (!/^\+?\d+$/.test(value) || !Number.isSafeInteger(numeric)) invalid('Invalid memo index.');
        return { display: value, numeric };
      }
      if (op.name === 'FLOAT') {
        if (!/^[+-]?(?:(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?|inf(?:inity)?|nan)$/i.test(value)) {
          invalid('Invalid floating-point literal.');
        }
      } else {
        const from = line[0] === 43 || line[0] === 45 ? 1 : 0;
        const end = op.name === 'LONG' && line.at(-1) === 76 ? line.length - 1 : line.length;
        if (from === end || end === 0) invalid('Empty integer literal.');
        for (let i = from; i < end; i++) {
          if (line[i] < 48 || line[i] > 57) invalid('Invalid decimal integer.');
        }
        if (op.name === 'INT' && (value === '00' || value === '01')) {
          return { display: value === '01' ? 'True' : 'False' };
        }
      }
      return { display: value };
    }
    default:
      return sizedOperand(reader, op.operand);
  }
}

export interface StackValue {
  label: string;
  origin: number;
  text?: string;
  global?: string;
  dynamic?: boolean;
}

export interface TraceStep {
  ordinal: number;
  name: string;
  start: number;
  end: number;
  operand: string;
  effect: string;
  before: number;
  after: number;
  top: StackValue[];
  memoSize: number;
  critical: boolean;
}

export interface PickleData {
  protocol: number;
  declared: boolean;
  trace: TraceStep[];
  frames: number;
  instructions: number;
  peak: number;
  result?: StackValue;
}

// Match resolved global names only. Ordinary strings can contain the same text.
function criticalGlobal(name: string): boolean {
  return /^(?:(?:os|posix|nt)\.system|(?:builtins|__builtin__)\.(?:eval|exec)|torch\._utils\._rebuild_tensor(?:_v[23])?)$/.test(name)
    || /^(?:subprocess|importlib|socket|pip)\./.test(name);
}

class Machine {
  readonly stack: StackValue[] = [];
  readonly marks: number[] = [];
  readonly memo = new Map<number, StackValue>();
  result?: StackValue;
  critical = false;
  effect = '';
  origin = 0;

  constructor(readonly report: (code: string, message: string, severity: FormatDiagnostic['severity']) => void) {}

  push(label: string, fields: Partial<StackValue> = {}) {
    this.stack.push({ label, origin: this.origin, ...fields });
  }

  require(count: number) {
    const available = this.stack.length - ((this.marks.at(-1) ?? -1) + 1);
    if (available < count) {
      throw new PickleFault('STACK_UNDERFLOW', `Needs ${count} stack value(s), found ${available}.`);
    }
  }

  take(count: number): StackValue[] {
    this.require(count);
    return this.stack.splice(this.stack.length - count, count);
  }

  mark(): number {
    const index = this.marks.pop();
    if (index === undefined) throw new PickleFault('MISSING_MARK', 'No matching MARK on the stack.');
    return index;
  }

  reference(target: string, action: string) {
    this.effect = `${action} ${target}`;
    if (criticalGlobal(target)) {
      this.critical = true;
      this.report('CRITICAL_RCE', `CRITICAL RCE indicator · ${this.effect}.`, 'error');
    }
  }

  construct(target: StackValue, action: string) {
    this.reference(target.global ?? target.label, action);
    if (!this.critical) this.report('OBJECT_HOOK', this.effect, 'info');
    this.push(target.global ? `object from ${target.global}` : 'object', { dynamic: true });
  }

  execute(name: string, arg: Operand) {
    const stack = this.stack;
    switch (name) {
      case 'PROTO': case 'FRAME':
        return;
      case 'STOP':
        [this.result] = this.take(1);
        this.effect = `Return ${this.result.label}`;
        if (stack.length) this.report('RESIDUAL_STACK', 'Values remain below the return value.', 'warning');
        return;
      case 'MARK':
        this.marks.push(stack.length);
        this.push('MARK');
        return;
      case 'POP':
        if (this.marks.at(-1) === stack.length - 1) this.marks.pop();
        else this.require(1);
        stack.pop();
        return;
      case 'DUP':
        this.require(1);
        stack.push(stack[stack.length - 1]);
        return;
      case 'POP_MARK': case 'LIST': case 'TUPLE': case 'DICT': case 'FROZENSET':
      case 'APPENDS': case 'ADDITEMS': case 'SETITEMS': case 'INST': case 'OBJ': {
        const mark = this.mark();
        const count = stack.length - mark - 1;
        const first = stack[mark + 1];
        stack.length = mark;
        if ((name === 'DICT' || name === 'SETITEMS') && count % 2) invalid('Unpaired dictionary key.');
        if (name === 'POP_MARK') return;
        if (['APPENDS', 'ADDITEMS', 'SETITEMS'].includes(name)) {
          this.require(1);
          this.effect = name === 'SETITEMS' ? `Assign ${count / 2} key/value pairs` : `Add ${count} items`;
        } else if (name === 'INST' || name === 'OBJ') {
          if (name === 'OBJ' && !first) invalid('OBJ requires a class after MARK.');
          this.construct(arg.global ? { label: arg.global, global: arg.global, origin: this.origin } : first, 'Instantiate');
        } else {
          this.push(name.toLowerCase());
          this.effect = `Collect ${count} marked values`;
        }
        return;
      }
      case 'APPEND': case 'SETITEM': case 'BUILD': {
        const count = name === 'SETITEM' ? 2 : 1;
        this.require(count + 1);
        stack.length -= count;
        if (name === 'BUILD') {
          this.effect = `Restore state on ${stack.at(-1)!.label}`;
          this.report('OBJECT_HOOK', this.effect, 'info');
        }
        return;
      }
      case 'TUPLE1': case 'TUPLE2': case 'TUPLE3':
        this.take(Number(name.at(-1)));
        this.push('tuple');
        return;
      case 'GET': case 'BINGET': case 'LONG_BINGET': {
        const value = this.memo.get(arg.numeric!);
        if (!value) throw new PickleFault('MISSING_MEMO', `Memo slot ${arg.numeric} is undefined.`);
        stack.push(value);
        this.effect = `Read memo[${arg.numeric}] → ${value.label}`;
        return;
      }
      case 'PUT': case 'BINPUT': case 'LONG_BINPUT': case 'MEMOIZE': {
        this.require(1);
        const index = arg.numeric ?? this.memo.size;
        this.memo.set(index, stack[stack.length - 1]);
        this.effect = `Write memo[${index}]`;
        return;
      }
      case 'GLOBAL': case 'STACK_GLOBAL': {
        let target = arg.global;
        if (name === 'STACK_GLOBAL') {
          const [module, symbol] = this.take(2);
          if (module.dynamic || symbol.dynamic) {
            this.effect = 'Global name depends on a runtime value';
            this.report('DYNAMIC_GLOBAL', this.effect, 'warning');
            this.push('runtime global', { dynamic: true });
            return;
          }
          if (module.text === undefined || symbol.text === undefined) {
            invalid('STACK_GLOBAL requires module and name strings.');
          }
          target = `${module.text}.${symbol.text}`;
        }
        this.reference(target!, 'Resolve');
        this.push(target!, { global: target });
        return;
      }
      case 'REDUCE': case 'NEWOBJ': case 'NEWOBJ_EX': {
        const [target] = this.take(name === 'NEWOBJ_EX' ? 3 : 2);
        this.construct(target, name === 'REDUCE' ? 'Call' : 'Construct');
        return;
      }
      case 'EXT1': case 'EXT2': case 'EXT4':
        if (arg.numeric! <= 0) invalid('Extension codes must be positive.');
        this.effect = `Resolve extension registry entry ${arg.numeric}`;
        this.report('EXTENSION_LOOKUP', this.effect, 'warning');
        this.push(`extension[${arg.numeric}]`, { dynamic: true });
        return;
      case 'PERSID': case 'BINPERSID': {
        const id = name === 'PERSID' ? arg.display : this.take(1)[0].label;
        this.effect = `Resolve persistent ID ${id}`;
        this.report('PERSISTENT_ID', this.effect, 'warning');
        this.push('persistent object', { dynamic: true });
        return;
      }
      case 'NEXT_BUFFER':
        this.push('external buffer');
        return;
      case 'READONLY_BUFFER':
        this.take(1);
        this.push('read-only buffer');
        return;
      case 'NONE': this.push('None'); return;
      case 'NEWTRUE': this.push('True'); return;
      case 'NEWFALSE': this.push('False'); return;
      case 'EMPTY_LIST': case 'EMPTY_DICT': case 'EMPTY_TUPLE': case 'EMPTY_SET':
        this.push(name.substring(6).toLowerCase());
        return;
      default:
        this.push(arg.display, { text: arg.text });
    }
  }
}


function appearance(name: string, critical: boolean): [ByteRegion['category'], ColorIndex] {
  if (critical) return ['code', 6];
  if (name === 'PROTO' || name === 'FRAME') return ['header', 1];
  if (name === 'STOP') return ['trailer', 3];
  if (['MEMOIZE', 'GET', 'BINGET', 'LONG_BINGET', 'PUT', 'BINPUT', 'LONG_BINPUT'].includes(name)) {
    return ['index', 8];
  }
  return ['code', 2];
}

function disassemble(bytes: Uint8Array, capture: boolean) {
  const reader = new Reader(bytes);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: PickleData = { protocol: 0, declared: false, trace: [], frames: 0, instructions: 0, peak: 0 };
  let start = 0;
  let frameEnd = -1;
  let valid = true;
  let stopped = false;
  let interrupted = false;
  const findingCounts = new Map<string, number>();
  let omittedFindings = 0;
  let omittedSteps = 0;
  let gapStart: number | undefined;
  let firstGap: number | undefined;

  function closeGap(end: number) {
    if (gapStart === undefined) return;
    regions.push({
      id: `pickle-gap-${gapStart}`, name: 'Condensed instructions', start: gapStart, end,
      category: 'code', colorIndex: 2, summary: 'Scanned instructions beyond the detailed trace limit.',
    });
    gapStart = undefined;
  }

  function report(code: string, message: string, severity: FormatDiagnostic['severity']) {
    if (severity === 'error' && code !== 'CRITICAL_RCE') valid = false;
    if (!capture) return;
    const count = findingCounts.get(code) ?? 0;
    findingCounts.set(code, count + 1);
    if (count >= MAX_FINDINGS_PER_CODE) {
      omittedFindings++;
      return;
    }
    diagnostics.push({ code, message, severity, start, end: Math.max(start, reader.pos - 1) });
  }

  const machine = new Machine(report);
  while (reader.pos < bytes.length && !stopped && !interrupted) {
    start = reader.pos;
    if (machine.stack.length + machine.memo.size > MAX_VM_SLOTS) {
      report('ANALYSIS_LIMIT', 'VM stack and memo exceeded the analysis memory budget.', 'warning');
      valid = false;
      interrupted = true;
      break;
    }
    data.instructions++;
    if (start === frameEnd) {
      reader.limit = bytes.length;
      frameEnd = -1;
    }

    const code = bytes[reader.pos++];
    const op = opcodes.get(code);
    const name = op?.name ?? `UNKNOWN 0x${code.toString(16).padStart(2, '0')}`;
    const before = machine.stack.length;
    machine.critical = false;
    machine.origin = start;
    machine.effect = '';
    let operand: Operand = { display: '' };
    try {
      if (!op) throw new PickleFault('UNKNOWN_OPCODE', `Unknown pickle opcode 0x${code.toString(16)}.`);
      operand = readOperand(reader, op);
      if (name === 'PROTO') {
        const version = operand.numeric!;
        if (version > 5) throw new PickleFault('UNSUPPORTED_PROTOCOL', `Unsupported protocol ${version}.`);
        if (start !== 0) report('MISPLACED_PROTO', 'PROTO occurs after the start of the stream.', 'warning');
        data.protocol = version;
        data.declared = true;
      } else if (!data.declared) {
        data.protocol = Math.max(data.protocol, op.protocol);
      } else if (op.protocol > data.protocol) {
        report('PROTOCOL_MISMATCH', `${name} requires protocol ${op.protocol}, header declares ${data.protocol}.`, 'warning');
      }
      if (name === 'FRAME') {
        if (frameEnd !== -1) throw new PickleFault('FRAME_BOUNDARY', 'New FRAME inside an unfinished frame.');
        data.frames++;
        const size = operand.numeric!;
        if (size > bytes.length - reader.pos) {
          report('TRUNCATED_FRAME', `FRAME declares ${size} bytes, only ${bytes.length - reader.pos} remain.`, 'error');
        }
        frameEnd = reader.pos + Math.min(size, bytes.length - reader.pos);
        reader.limit = frameEnd;
      }
      machine.execute(name, operand);
      stopped = name === 'STOP';
      if (stopped && reader.pos < frameEnd) {
        report('EARLY_STOP', 'STOP occurs before the end of its FRAME.', 'warning');
      }
    } catch (err) {
      if (!(err instanceof PickleFault)) throw err;
      machine.effect = err.message;
      report(err.code, err.message, 'error');
      interrupted = true;
    }
    if (!capture) continue;
    const after = machine.stack.length;
    data.peak = Math.max(data.peak, after);
    const preserveFinding = machine.critical && (findingCounts.get('CRITICAL_RCE') ?? 0) <= MAX_FINDINGS_PER_CODE;
    if (data.instructions > TRACE_LIMIT && !stopped && !interrupted && !preserveFinding) {
      gapStart ??= start;
      firstGap ??= start;
      omittedSteps++;
      continue;
    }
    closeGap(start - 1);
    const end = reader.pos - 1;
    const effect = machine.effect || (name === 'FRAME' ? `${operand.display}-byte frame` : operand.display || name);
    data.trace.push({
      ordinal: data.instructions, name, start, end, operand: operand.display, effect, before, after,
      top: machine.stack.slice(-5), memoSize: machine.memo.size, critical: machine.critical,
    });
    const [category, colorIndex] = appearance(name, machine.critical);
    const region: ByteRegion = {
      id: `pickle-${start}`, name, start, end, category, colorIndex, summary: effect,
      fields: [
        { key: 'Opcode', value: `0x${code.toString(16).padStart(2, '0')} · ${name}`, offset: start, length: 1 },
        { key: 'Stack depth', value: `${before} → ${after}` },
      ],
    };
    if (operand.display && end > start) {
      region.fields!.push({ key: 'Operand', value: operand.display, offset: start + 1, length: end - start });
    }
    regions.push(region);
  }

  closeGap(reader.pos - 1);
  if (omittedSteps) diagnostics.push({
    severity: 'info', code: 'CONDENSED_TRACE',
    message: `${omittedSteps} instructions were scanned and grouped after the detailed trace limit.`,
    start: firstGap, end: firstGap,
  });
  if (omittedFindings) diagnostics.push({
    severity: 'warning', code: 'ADDITIONAL_FINDINGS',
    message: `${omittedFindings} repeated findings omitted. The first ${MAX_FINDINGS_PER_CODE} of each kind are shown.`,
    start, end: start,
  });
  data.result = machine.result;
  if (capture && !stopped && !interrupted) {
    diagnostics.push({
      severity: 'error', code: 'MISSING_STOP', message: 'Input ended before a STOP opcode.',
      ...(bytes.length ? { start: bytes.length - 1, end: bytes.length - 1 } : {}),
    });
  }
  if (capture && reader.pos < bytes.length) {
    const trailing = stopped;
    const rest: ByteRegion = {
      id: 'pickle-rest', name: trailing ? 'Bytes after STOP' : 'Uninspected bytes',
      start: reader.pos, end: bytes.length - 1, category: 'payload', colorIndex: 8,
      summary: trailing ? 'Outside the first pickle stream.' : 'Disassembly ended before this range.',
    };
    regions.push(rest);
    if (trailing) diagnostics.push({
      severity: 'warning', code: 'TRAILING_BYTES', message: `${bytes.length - reader.pos} bytes follow STOP.`,
      start: rest.start, end: rest.end,
    });
  }
  return { valid: valid && stopped, consumed: reader.pos, data, regions, diagnostics, cleanStack: !machine.stack.length };
}

const foreignHeaders = [
  [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10],
  Array.from('SQLite format 3\0', c => c.charCodeAt(0)),
  [0, 0x61, 0x73, 0x6d], [0x25, 0x50, 0x44, 0x46, 0x2d],
  [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8],
  [0x7f, 0x45, 0x4c, 0x46],
];

export function detectPickle(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.length < 2 || !opcodes.has(bytes[0])) return false;
  const modern = bytes[0] === 0x80;
  if (modern && (bytes[1] < 2 || bytes[1] > 5)) return false;
  const named = /\.(?:pkl|pickle|joblib)$/i.test(fileName ?? '');
  if (!modern) {
    if (!named && bytes.at(-1) !== 0x2e) return false;
    if (foreignHeaders.some(header => header.every((b, i) => bytes[i] === b))) return false;
  }
  const parsed = disassemble(bytes, false);
  return parsed.valid && (modern || (parsed.cleanStack && (named || parsed.consumed === bytes.length)));
}

export function parsePickle(bytes: Uint8Array): ParsedFile {
  const { data, regions, diagnostics } = disassemble(bytes, true);
  const groups = new Map<ByteRegion['category'], { label: string; bytes: number; colorIndex: ColorIndex }>();
  for (const region of regions) {
    const group = groups.get(region.category) ?? {
      label: { header: 'Protocol & frames', index: 'Memo operations', code: 'VM instructions',
        trailer: 'STOP', payload: 'Uninspected bytes', metadata: 'Metadata', padding: 'Padding' }[region.category],
      bytes: 0, colorIndex: region.colorIndex,
    };
    group.bytes += region.end - region.start + 1;
    groups.set(region.category, group);
  }
  return {
    formatId: 'pickle', formatName: 'Python Pickle VM',
    summary: `Protocol ${data.protocol}${data.declared ? '' : ' (inferred minimum)'} · ${data.instructions} instructions · peak stack ${data.peak}.`,
    regions, diagnostics, bloat: [...groups.values()], data,
  };
}
