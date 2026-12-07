import type {
  ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile,
} from '../../core/types';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const ZIP64_END = 0x06064b50;
const LOCATOR = 0x07064b50;
const DESCRIPTOR = 0x08074b50;
const MAX_ENTRIES = 4096;
const MAX_OPS = 65536;
const decoder = new TextDecoder('utf-8', { ignoreBOM: true });

type Report = (code: string, message: string, start: number, end?: number,
  severity?: FormatDiagnostic['severity']) => void;

export interface PickleOp {
  start: number;
  end: number;
  name: string;
  operand: string;
  risk?: string;
}

export type EntryKind = 'Pickle' | 'Storage' | 'Metadata' | 'Unexpected';

export interface CheckpointEntry {
  name: string;
  kind: EntryKind;
  header: ByteRegion;
  payload?: ByteRegion;
  directory?: ByteRegion;
  descriptor?: ByteRegion;
  readable: boolean;
  ops: PickleOp[];
  value?: string;
}

export interface CheckpointData {
  entries: CheckpointEntry[];
  version?: string;
  byteorder?: string;
}

function viewOf(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function signature(view: DataView, at: number, value: number) {
  return at >= 0 && at + 4 <= view.byteLength && view.getUint32(at, true) === value;
}

function textAt(bytes: Uint8Array, at: number, length: number) {
  return decoder.decode(bytes.subarray(at, at + length));
}

function preview(bytes: Uint8Array, start: number, length: number) {
  return textAt(bytes, start, Math.min(length, 160)) + (length > 160 ? '…' : '');
}

// A checkpoint can have a single archive-name prefix, chosen by torch.save.
const marker = /^(?:[^/\\]+\/)?(?:data\.pkl|byteorder)$/;
function findDirectory(view: DataView) {
  const floor = Math.max(0, view.byteLength - 22 - 65535);
  for (let at = view.byteLength - 22; at >= floor; at--) {
    if (!signature(view, at, END)) continue;
    const end = at + 22 + view.getUint16(at + 20, true);
    if (end > view.byteLength) continue;
    let start = view.getUint32(at + 16, true);
    let size = view.getUint32(at + 12, true);
    let count = view.getUint16(at + 10, true);
    let trailer = at;
    if (signature(view, at - 20, LOCATOR)) {
      trailer = Number(view.getBigUint64(at - 12, true));
      if (trailer + 56 > at - 20 || !signature(view, trailer, ZIP64_END)) continue;
      count = Number(view.getBigUint64(trailer + 32, true));
      size = Number(view.getBigUint64(trailer + 40, true));
      start = Number(view.getBigUint64(trailer + 48, true));
    }
    if (start + size !== trailer || !signature(view, start, CENTRAL)) continue;
    return { start, stop: trailer, count, end };
  }
}

interface MemberHeader {
  start: number;
  stop: number;
  name: string;
  nameAt: number;
  nameLength: number;
  flags: number;
  method: number;
  size: number;
  sizeAt: number;
  sizeWidth: number;
  expanded: number;
  localAt: number;
  wideSizes: boolean;
}

function readHeader(bytes: Uint8Array, view: DataView, start: number, limit: number,
  indexed: boolean): MemberHeader | undefined {
  const nameAt = start + (indexed ? 46 : 30);
  if (nameAt > limit || !signature(view, start, indexed ? CENTRAL : LOCAL)) return;
  const base = start + (indexed ? 2 : 0);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const nameLength = u16(base + 26);
  const extraAt = nameAt + nameLength;
  const extraEnd = extraAt + u16(base + 28);
  const stop = extraEnd + (indexed ? u16(start + 32) : 0);
  if (stop > limit) return;

  let sizeAt = base + 18;
  let sizeWidth = 4;
  let size = u32(sizeAt);
  let expanded = u32(base + 22);
  let localAt = indexed ? u32(start + 42) : start;
  const sentinel = 0xffffffff;
  const wideSizes = size === sentinel || expanded === sentinel;
  if (wideSizes || localAt === sentinel) {
    let extra = extraAt;
    while (extra + 4 <= extraEnd) {
      const end = extra + 4 + u16(extra + 2);
      if (end > extraEnd) return;
      if (u16(extra) === 1) {
        let pos = extra + 4;
        const next = () => {
          pos += 8;
          return pos <= end ? Number(view.getBigUint64(pos - 8, true)) : NaN;
        };
        if (expanded === sentinel) expanded = next();
        if (size === sentinel) {
          sizeAt = pos;
          sizeWidth = 8;
          size = next();
        }
        if (localAt === sentinel) localAt = next();
        break;
      }
      extra = end;
    }
    if (extra + 4 > extraEnd || ![size, expanded, localAt].every(Number.isSafeInteger)) return;
  }
  return {
    start, stop, nameAt, nameLength, name: textAt(bytes, nameAt, nameLength),
    flags: u16(base + 6), method: u16(base + 8), size, sizeAt, sizeWidth, expanded, localAt, wideSizes,
  };
}

export function detectPytorch(bytes: Uint8Array, fileName?: string): boolean {
  const view = viewOf(bytes);
  if (!signature(view, 0, LOCAL)) return false;
  if (/\.(pt|pth|ckpt)$/i.test(fileName ?? '')) return true;
  const directory = findDirectory(view);
  let pos = directory?.start ?? 0;
  const limit = directory?.stop ?? bytes.length;
  for (let i = 0; i < MAX_ENTRIES && pos < limit; i++) {
    const header = readHeader(bytes, view, pos, limit, Boolean(directory));
    if (!header) break;
    if (marker.test(header.name)) {
      if (!directory) return true;
      const local = readHeader(bytes, view, header.localAt, directory.start, false);
      if (local?.name === header.name) return true;
    }
    if (!directory && (header.flags & 8)) break;
    pos = header.stop + (directory ? 0 : header.size);
  }
  return false;
}

// Protocols 0–5. The operand encoding determines the next instruction boundary.
type Encoding = 'none' | 'u1' | 'u2' | 'i4' | 'u4' | 'u8' | 'float8' | 'line' |
  'pair' | 'text1' | 'text4' | 'text8' | 'blob1' | 'blob4' | 'blob8' | 'long1' | 'long4';
const instructions: Partial<Record<number, [name: string, encoding?: Encoding]>> = {
  0x28: ['MARK'],
  0x29: ['EMPTY_TUPLE'],
  0x2e: ['STOP'],
  0x30: ['POP'],
  0x31: ['POP_MARK'],
  0x32: ['DUP'],
  0x42: ['BINBYTES', 'blob4'],
  0x43: ['SHORT_BINBYTES', 'blob1'],
  0x46: ['FLOAT', 'line'],
  0x47: ['BINFLOAT', 'float8'],
  0x49: ['INT', 'line'],
  0x4a: ['BININT', 'i4'],
  0x4b: ['BININT1', 'u1'],
  0x4c: ['LONG', 'line'],
  0x4d: ['BININT2', 'u2'],
  0x4e: ['NONE'],
  0x50: ['PERSID', 'line'],
  0x51: ['BINPERSID'],
  0x52: ['REDUCE'],
  0x53: ['STRING', 'line'],
  0x54: ['BINSTRING', 'text4'],
  0x55: ['SHORT_BINSTRING', 'text1'],
  0x56: ['UNICODE', 'line'],
  0x58: ['BINUNICODE', 'text4'],
  0x5d: ['EMPTY_LIST'],
  0x61: ['APPEND'],
  0x62: ['BUILD'],
  0x63: ['GLOBAL', 'pair'],
  0x64: ['DICT'],
  0x65: ['APPENDS'],
  0x67: ['GET', 'line'],
  0x68: ['BINGET', 'u1'],
  0x69: ['INST', 'pair'],
  0x6a: ['LONG_BINGET', 'u4'],
  0x6c: ['LIST'],
  0x6f: ['OBJ'],
  0x70: ['PUT', 'line'],
  0x71: ['BINPUT', 'u1'],
  0x72: ['LONG_BINPUT', 'u4'],
  0x73: ['SETITEM'],
  0x74: ['TUPLE'],
  0x75: ['SETITEMS'],
  0x7d: ['EMPTY_DICT'],
  0x80: ['PROTO', 'u1'],
  0x81: ['NEWOBJ'],
  0x82: ['EXT1', 'u1'],
  0x83: ['EXT2', 'u2'],
  0x84: ['EXT4', 'i4'],
  0x85: ['TUPLE1'],
  0x86: ['TUPLE2'],
  0x87: ['TUPLE3'],
  0x88: ['NEWTRUE'],
  0x89: ['NEWFALSE'],
  0x8a: ['LONG1', 'long1'],
  0x8b: ['LONG4', 'long4'],
  0x8c: ['SHORT_BINUNICODE', 'text1'],
  0x8d: ['BINUNICODE8', 'text8'],
  0x8e: ['BINBYTES8', 'blob8'],
  0x8f: ['EMPTY_SET'],
  0x90: ['ADDITEMS'],
  0x91: ['FROZENSET'],
  0x92: ['NEWOBJ_EX'],
  0x93: ['STACK_GLOBAL'],
  0x94: ['MEMOIZE'],
  0x95: ['FRAME', 'u8'],
  0x96: ['BYTEARRAY8', 'blob8'],
  0x97: ['NEXT_BUFFER'],
  0x98: ['READONLY_BUFFER'],
};

interface Operand {
  next: number;
  display: string;
  module?: string;
  symbol?: string;
}

function readOperand(bytes: Uint8Array, view: DataView, at: number, limit: number,
  encoding: Encoding): Operand | undefined {
  if (encoding === 'none') return { next: at, display: '' };
  if (encoding === 'line' || encoding === 'pair') {
    const newline = bytes.subarray(at, limit).indexOf(10);
    if (newline < 0) return;
    const first = preview(bytes, at, newline);
    const next = at + newline + 1;
    if (encoding === 'line') return { next, display: first };
    const length = bytes.subarray(next, limit).indexOf(10);
    if (length < 0) return;
    const symbol = preview(bytes, next, length);
    return { next: next + length + 1, display: first + '.' + symbol, module: first, symbol };
  }

  const width = Number(encoding.at(-1));
  if (at + width > limit) return;
  let n: number;
  switch (width) {
    case 1: n = bytes[at]; break;
    case 2: n = view.getUint16(at, true); break;
    case 4: n = encoding === 'i4' ? view.getInt32(at, true) : view.getUint32(at, true); break;
    default:
      n = encoding === 'float8' ? view.getFloat64(at) : Number(view.getBigUint64(at, true));
  }

  const next = at + width;
  if (!encoding.startsWith('text') && !encoding.startsWith('blob') && !encoding.startsWith('long')) {
    return { next, display: String(n) };
  }
  if (n > limit - next) return;
  if (encoding.startsWith('long') && n <= 16) {
    // Pickle LONG1/LONG4 use signed little-endian two's complement.
    let value = n && (bytes[next + n - 1] & 0x80) ? -1n : 0n;
    for (let i = n - 1; i >= 0; i--) value = (value << 8n) | BigInt(bytes[next + i]);
    return { next: next + n, display: String(value) };
  }
  return {
    next: next + n,
    display: encoding.startsWith('text') ? preview(bytes, next, n) : n + ' bytes',
  };
}

interface GlobalRef {
  target: string;
  risk: boolean;
}
const mark = Symbol('MARK');
type StackItem = string | GlobalRef | typeof mark | undefined;

function globalRef(module: string, symbol: string): GlobalRef {
  const risk = ['os', 'posix', 'nt', 'subprocess'].includes(module) ||
    (['builtins', '__builtin__'].includes(module) &&
      ['eval', 'exec', 'execfile', 'compile', '__import__', 'open'].includes(symbol));
  return { target: module + '.' + symbol, risk };
}

function disassemble(bytes: Uint8Array, view: DataView, start: number, stop: number,
  ops: PickleOp[], budget: number, report: Report) {
  const stack: StackItem[] = [];
  const memo = new Map<string, StackItem>();
  const popMark = () => {
    while (stack.length && stack.pop() !== mark) { /* discard marked arguments */ }
  };
  let pos = start;
  let frameEnd = start;
  while (pos < stop && ops.length < budget) {
    const at = pos;
    const instruction = instructions[bytes[pos++]];
    if (!instruction) {
      report('UNKNOWN_OPCODE', 'Unknown pickle opcode. Disassembly stops here.', at);
      return;
    }
    const [name, encoding = 'none'] = instruction;
    const arg = readOperand(bytes, view, pos, at < frameEnd ? frameEnd : stop, encoding);
    if (!arg) {
      report('TRUNCATED_OPCODE', name + ' operand exceeds its pickle or frame boundary.', at,
        Math.min(stop, at < frameEnd ? frameEnd : stop) - 1);
      return;
    }
    pos = arg.next;
    const op: PickleOp = { name, operand: arg.display, start: at, end: pos - 1 };
    ops.push(op);

    // Only track strings, global identities and stack shape. Never construct Python objects.
    let ref: GlobalRef | undefined;
    switch (name) {
      case 'STOP':
        if (pos < stop) report('PICKLE_TRAILER', 'Extra data follows pickle STOP.', pos, stop - 1);
        return;
      case 'FRAME':
        frameEnd = pos + Number(arg.display);
        if (frameEnd > stop) {
          report('PICKLE_FRAME', 'Declared pickle frame exceeds its member.', at, op.end);
          frameEnd = stop;
        }
        break;
      case 'PROTO':
        if (Number(arg.display) > 5) report('PICKLE_PROTOCOL', 'Unknown pickle protocol ' + arg.display, at, op.end);
        break;
      case 'MARK': stack.push(mark); break;
      case 'POP_MARK': popMark(); break;
      case 'POP': stack.pop(); break;
      case 'DUP': stack.push(stack.at(-1)); break;
      case 'PUT': case 'BINPUT': case 'LONG_BINPUT':
        memo.set(arg.display, stack.at(-1));
        break;
      case 'MEMOIZE': memo.set(String(memo.size), stack.at(-1)); break;
      case 'GET': case 'BINGET': case 'LONG_BINGET':
        stack.push(memo.get(arg.display));
        break;
      case 'STACK_GLOBAL': {
        const symbol = stack.pop();
        const module = stack.pop();
        if (typeof symbol === 'string' && typeof module === 'string') {
          ref = globalRef(module, symbol);
        } else {
          report('UNRESOLVED_GLOBAL', 'STACK_GLOBAL target could not be resolved.', at);
        }
        stack.push(ref);
        break;
      }
      case 'GLOBAL':
        ref = globalRef(arg.module!, arg.symbol!);
        stack.push(ref);
        break;
      case 'INST':
        ref = globalRef(arg.module!, arg.symbol!);
        popMark();
        stack.push(undefined);
        break;
      case 'REDUCE': {
        stack.pop(); // Argument tuple
        const callable = stack.pop();
        if (typeof callable === 'object') {
          op.operand = callable.target;
          if (callable.risk) {
            op.risk = 'Potential RCE';
            report('PICKLE_RCE_REDUCE', 'REDUCE invokes ' + callable.target + ' during unpickling.',
              at, op.end, 'error');
          }
        }
        stack.push(undefined);
        break;
      }
      case 'STRING': stack.push(arg.display.slice(1, -1)); break;
      case 'UNICODE': case 'BINUNICODE': case 'SHORT_BINUNICODE': case 'BINUNICODE8':
      case 'BINSTRING': case 'SHORT_BINSTRING':
        stack.push(arg.display);
        break;
      case 'APPEND': case 'BUILD': stack.pop(); break;
      case 'SETITEM': stack.pop(); stack.pop(); break;
      case 'APPENDS': case 'SETITEMS': case 'ADDITEMS': popMark(); break;
      case 'DICT': case 'LIST': case 'TUPLE': case 'OBJ': case 'FROZENSET':
        popMark();
        stack.push(undefined);
        break;
      case 'TUPLE3': case 'NEWOBJ_EX':
        stack.splice(-3);
        stack.push(undefined);
        break;
      case 'TUPLE2': case 'NEWOBJ':
        stack.splice(-2);
        stack.push(undefined);
        break;
      case 'BINPERSID': case 'TUPLE1': case 'READONLY_BUFFER':
        stack.pop();
        stack.push(undefined);
        break;
      default: stack.push(undefined);
    }
    if (ref) {
      op.operand = ref.target;
      if (ref.risk) {
        op.risk = 'Risky global';
        report('PICKLE_RISKY_GLOBAL', name + ' references ' + ref.target + '.', at, op.end);
      }
    }
  }
  if (pos < stop) report('OPCODE_LIMIT', 'Opcode inspection limit reached.', pos, stop - 1);
  else report('MISSING_STOP', 'Pickle stream ends before STOP.', Math.max(start, stop - 1));
}

const metadataNames = new Set([
  'version', '.data/version', 'byteorder', '.data/serialization_id', '.format_version', '.storage_alignment',
]);

function relativeName(name: string, root: string) {
  return name.startsWith(root) ? name.slice(root.length) : undefined;
}

function classify(name: string | undefined): EntryKind {
  if (name === 'data.pkl') return 'Pickle';
  if (name && /^data\/\d+$/.test(name)) return 'Storage';
  if (name && metadataNames.has(name)) return 'Metadata';
  return 'Unexpected';
}

export function parsePytorch(bytes: Uint8Array): ParsedFile {
  const view = viewOf(bytes);
  const entries: CheckpointEntry[] = [];
  const data: CheckpointData = { entries };
  const parsed: ParsedFile = {
    formatId: 'pytorch', formatName: 'PyTorch Checkpoint', summary: 'Checkpoint archive is incomplete.',
    regions: [], diagnostics: [], bloat: [], data,
  };
  const report: Report = (code, message, start, end = start, severity = 'warning') => {
    const last = bytes.length - 1;
    const bounds = bytes.length ? {
      start: Math.max(0, Math.min(start, last)),
      end: Math.max(0, Math.min(Math.max(start, end), last)),
    } : {};
    parsed.diagnostics.push({ code, severity, message, ...bounds });
  };
  function region(name: string, start: number, end: number, category: ByteRegion['category'],
    colorIndex: ColorIndex, summary: string): ByteRegion {
    const item = { name, id: category + '-' + start, start, end, category, colorIndex, summary };
    parsed.regions.push(item);
    return item;
  }
  function checkPath(h: MemberHeader) {
    if (/(^|[/\\])\.\.([/\\]|$)|^[/\\]|^[a-z]:/i.test(h.name)) {
      report('ZIP_SLIP', 'Zip-Slip path can escape the extraction directory.',
        h.nameAt, h.nameAt + h.nameLength - 1, 'error');
    }
  }
  if (!signature(view, 0, LOCAL)) {
    report('INVALID_MAGIC', 'Expected a PK 03 04 local file header.', 0, 3, 'error');
    return parsed;
  }

  const directory = findDirectory(view);
  const index = new Map<number, { header: MemberHeader; region: ByteRegion }>();
  if (directory) {
    let pos = directory.start;
    let count = 0;
    while (pos < directory.stop && count < MAX_ENTRIES) {
      const h = readHeader(bytes, view, pos, directory.stop, true);
      if (!h) break;
      const record = region('Directory · ' + h.name, pos, h.stop - 1, 'index', 6,
        'Central directory record pointing to local offset ' + h.localAt + '.');
      if (index.has(h.localAt) || h.localAt >= directory.start || !signature(view, h.localAt, LOCAL)) {
        report('LOCAL_OFFSET', 'Directory pointer is duplicated or invalid.', pos + 42, pos + 45);
      } else {
        index.set(h.localAt, { header: h, region: record });
      }
      const local = readHeader(bytes, view, h.localAt, directory.start, false);
      if (local?.name !== h.name) checkPath(h);
      pos = h.stop;
      count++;
    }
    if (pos !== directory.stop || count !== directory.count) {
      report('DIRECTORY_INCOMPLETE', 'Directory entries could not all be inspected.', pos);
    }
    region('End of central directory', directory.stop, directory.end - 1, 'trailer', 6,
      directory.count + ' declared archive members.');
    if (directory.end < bytes.length) {
      region('Appended data', directory.end, bytes.length - 1, 'trailer', 8, 'Bytes after the ZIP footer.');
      report('ARCHIVE_TRAILER', 'Extra bytes follow the ZIP archive.', directory.end, bytes.length - 1);
    }
  } else {
    report('MISSING_DIRECTORY', 'ZIP directory missing or invalid. Reading available local headers.', bytes.length - 1);
  }

  const offsets = [...index.keys()].sort((a, b) => a - b);
  const limit = directory?.start ?? bytes.length;
  let cursor = 0;
  let pos = 0;
  const members: { h: MemberHeader; entry: CheckpointEntry }[] = [];
  while (pos < limit && members.length < MAX_ENTRIES) {
    while (cursor < offsets.length && offsets[cursor] <= pos) cursor++;
    const boundary = offsets[cursor] ?? limit;
    const h = readHeader(bytes, view, pos, boundary, false);
    if (!h) {
      report('LOCAL_HEADER', 'Local header, filename or extra field is incomplete or invalid.', pos, boundary - 1);
      pos = boundary;
      continue;
    }
    const linked = index.get(pos);
    const indexed = linked?.header;
    const size = indexed?.size ?? h.size;
    const streamed = Boolean(h.flags & 8);
    const header = region('Local header · ' + h.name, pos, h.stop - 1, 'header', 1,
      'ZIP local header, member name and alignment fields.');
    header.fields = [
      { key: 'Filename', value: h.name, offset: h.nameAt, length: h.nameLength },
      { key: 'ZIP method', value: h.method === 0 ? 'Stored' : String(h.method), offset: pos + 8, length: 2 },
      { key: 'Packed size', value: String(size), offset: (indexed ?? h).sizeAt, length: (indexed ?? h).sizeWidth },
    ];
    const entry: CheckpointEntry = {
      name: h.name, kind: 'Unexpected', header, directory: linked?.region, ops: [], readable: true,
    };
    entries.push(entry);
    checkPath(h);
    if (directory && !indexed) report('UNINDEXED_MEMBER', 'Local member is absent from the directory.', pos);
    if (indexed && (indexed.name !== h.name || indexed.method !== h.method || indexed.flags !== h.flags ||
        (!streamed && (indexed.size !== h.size || indexed.expanded !== h.expanded)))) {
      report('HEADER_MISMATCH', 'Local and directory member declarations disagree.', pos, h.stop - 1);
      entry.readable = false;
    }
    if (h.method !== 0 || (h.flags & 1)) {
      report('OPAQUE_MEMBER', 'Compressed or encrypted member. Contents cannot be inspected in place.',
        pos + 6, pos + 9);
      entry.readable = false;
    } else if (size !== (indexed ?? h).expanded) {
      report('STORED_SIZE', 'Stored member has unequal packed and unpacked sizes.', (indexed ?? h).sizeAt);
    }
    members.push({ h, entry });
    if (streamed && !indexed) {
      entry.readable = false;
      report('UNRESOLVED_SIZE', 'Streamed member needs its directory entry to locate the payload end.', pos + 6);
      pos = boundary;
      continue;
    }
    const end = Math.min(h.stop + size, boundary);
    if (end > h.stop) {
      entry.payload = region(h.name, h.stop, end - 1, 'payload', 3, size + ' stored bytes declared.');
    }
    if (size > boundary - h.stop) {
      report('TRUNCATED_MEMBER', 'Member extends beyond its available bytes.', pos + 18, pos + 21);
    }
    pos = end;
    if (streamed) {
      const wide = h.wideSizes || indexed!.wideSizes;
      const signed = signature(view, pos, DESCRIPTOR);
      const descEnd = pos + (signed ? 4 : 0) + (wide ? 20 : 12);
      if (descEnd <= boundary) {
        entry.descriptor = region('Descriptor · ' + h.name, pos, descEnd - 1, 'metadata', 1,
          'Streamed member CRC and final sizes.');
        const sizesAt = pos + (signed ? 8 : 4);
        const packed = wide ? Number(view.getBigUint64(sizesAt, true)) : view.getUint32(sizesAt, true);
        const expandedAt = sizesAt + (wide ? 8 : 4);
        const expanded = wide ? Number(view.getBigUint64(expandedAt, true)) : view.getUint32(expandedAt, true);
        if (packed !== size || expanded !== indexed!.expanded) {
          report('DESCRIPTOR_SIZE', 'Descriptor sizes disagree with the directory.', sizesAt, descEnd - 1);
        }
        pos = descEnd;
      } else {
        report('TRUNCATED_DESCRIPTOR', 'Streamed member descriptor is incomplete.', pos);
        pos = boundary;
      }
    }
  }
  if (pos < limit) report('ENTRY_LIMIT', 'Archive inspection limit reached.', pos, limit - 1);

  const pickle = entries.find(e => marker.test(e.name) && e.name.endsWith('data.pkl'));
  const anchor = pickle ?? entries.find(e => marker.test(e.name));
  const root = anchor?.name.slice(0, anchor.name.lastIndexOf('/') + 1) ?? '';
  if (!pickle) report('MISSING_PICKLE', 'Checkpoint has no data.pkl member.', 0, 3);
  let ops = 0;
  const seen = new Set<string>();
  for (const { h, entry } of members) {
    const path = relativeName(h.name, root);
    entry.kind = classify(path);
    if (seen.has(h.name)) report('DUPLICATE_MEMBER', 'Duplicate archive member.', h.nameAt, h.nameAt + h.nameLength - 1);
    seen.add(h.name);
    if (entry.kind === 'Unexpected') {
      report('UNEXPECTED_ENTRY', 'Unexpected non-tensor archive entry: ' + h.name, h.nameAt, h.nameAt + h.nameLength - 1);
    }
    const payload = entry.payload;
    if (!payload) {
      if (entry.readable && entry.kind === 'Pickle') {
        report('EMPTY_PICKLE', 'Pickle member is empty.', h.nameAt, h.nameAt + h.nameLength - 1);
      }
      continue;
    }
    const length = payload.end - payload.start + 1;
    if (entry.kind === 'Storage') {
      payload.colorIndex = 3;
      payload.summary = 'Raw tensor storage ' + path!.slice(5) + ' · ' + length + ' bytes.';
    } else if (entry.kind === 'Pickle') {
      payload.category = 'code';
      payload.colorIndex = 5;
      if (entry.readable) disassemble(bytes, view, payload.start, payload.end + 1, entry.ops, MAX_OPS - ops, report);
      ops += entry.ops.length;
      payload.summary = entry.ops.length + ' pickle instructions decoded.';
    } else if (entry.kind === 'Metadata') {
      payload.category = 'metadata';
      payload.colorIndex = 2;
      if (entry.readable) {
        entry.value = preview(bytes, payload.start, length).trim();
        payload.fields = [{ key: path!, value: entry.value, offset: payload.start, length }];
        if (path === 'version' || path === '.data/version') data.version = entry.value;
        if (path === 'byteorder') {
          data.byteorder = entry.value;
          if (!['little', 'big'].includes(entry.value)) {
            report('INVALID_BYTEORDER', 'Expected little or big byte order.', payload.start, payload.end);
          }
        }
      }
    } else {
      payload.colorIndex = 8;
    }
  }

  parsed.regions.sort((a, b) => a.start - b.start);
  parsed.bloat = parsed.regions.map(r => ({
    label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
  }));
  parsed.summary = entries.length + ' ZIP members · ' + entries.filter(e => e.kind === 'Storage').length +
    ' tensor storages · ' + ops + ' pickle instructions';
  return parsed;
}
