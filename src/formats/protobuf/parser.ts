import type {
  ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile,
} from '../../core/types';

type WireType = 0 | 1 | 2 | 5;
const names = { 0: 'Varint', 1: 'Fixed64', 2: 'Length-delimited', 5: 'Fixed32' };
const colors: Record<WireType, ColorIndex> = { 0: 2, 1: 4, 2: 5, 5: 3 };
const fieldLimit = 8192;

interface Varint {
  value: bigint;
  next: number;
}

interface Frame {
  number: number;
  wire: WireType;
  tagEnd: number;
  payload: number;
  next: number;
  scalar?: bigint;
}

function issue(code: string, message: string, start: number, end: number): FormatDiagnostic {
  return { severity: 'error', code, message, start, end };
}

function readVarint(bytes: Uint8Array, start: number): Varint | FormatDiagnostic {
  let value = 0n;
  for (let i = 0; i < 10; i++) {
    const pos = start + i;
    if (pos >= bytes.length) {
      return issue('TRUNCATED_VARINT', 'Missing terminating varint byte.',
        Math.min(start, bytes.length - 1), bytes.length - 1);
    }
    const byte = bytes[pos];
    if (i === 9 && byte > 1) {
      return issue('VARINT_OVERFLOW', 'Varint exceeds 64 bits.', start, pos);
    }
    value |= BigInt(byte & 127) << BigInt(i * 7);
    if (byte < 128) return { value, next: pos + 1 };
  }
  // The tenth byte always terminates the read or triggers overflow above.
  return issue('VARINT_OVERFLOW', 'Varint exceeds ten bytes.', start, start + 9);
}

function readFrame(
  bytes: Uint8Array, start: number, warnings?: FormatDiagnostic[],
): Frame | FormatDiagnostic {
  function read(pos: number) {
    const result = readVarint(bytes, pos);
    if ('next' in result && result.next > pos + 1 && bytes[result.next - 1] === 0) {
      warnings?.push({
        severity: 'warning', code: 'PADDED_VARINT', message: 'Redundant high zero group in varint.',
        start: pos, end: result.next - 1,
      });
    }
    return result;
  }

  const tag = read(start);
  if ('code' in tag) return tag;
  if (tag.value < 8n || tag.value > 0xffffffffn) {
    return issue('INVALID_FIELD_NUMBER', 'Field number must be between 1 and 536870911.', start, tag.next - 1);
  }
  const number = Number(tag.value >> 3n);
  const wire = Number(tag.value & 7n);
  const tagEnd = tag.next - 1;
  if (wire === 0 || wire === 2) {
    const arg = read(tag.next);
    if ('code' in arg) return arg;
    if (wire === 0) {
      return { number, wire, tagEnd, payload: tag.next, next: arg.next, scalar: arg.value };
    }
    if (arg.value > 0x7fffffffn) {
      return issue('LENGTH_OVERFLOW', 'Length exceeds the Protobuf message size limit.', tag.next, arg.next - 1);
    }
    const next = arg.next + Number(arg.value);
    if (next > bytes.length) {
      return issue('TRUNCATED_PAYLOAD',
        `Length prefix declares ${arg.value} bytes, but only ${bytes.length - arg.next} remain.`,
        tag.next, arg.next - 1);
    }
    return { number, wire, tagEnd, payload: arg.next, next };
  }
  if (wire !== 1 && wire !== 5) {
    const message = wire === 3 || wire === 4 ? 'Deprecated groups are unsupported.' : 'Undefined wire type.';
    return issue('UNSUPPORTED_WIRE_TYPE', message, start, tagEnd);
  }
  const width = wire === 1 ? 8 : 4;
  const next = tag.next + width;
  if (next > bytes.length) {
    return issue('TRUNCATED_FIXED', `Field #${number} requires ${width} payload bytes.`,
      Math.min(tag.next, bytes.length - 1), bytes.length - 1);
  }
  return { number, wire, tagEnd, payload: tag.next, next };
}

const signatures = [
  [0x89, 0x50, 0x4e, 0x47], [0, 0x61, 0x73, 0x6d], [0x7f, 0x45, 0x4c, 0x46],
  [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8],
  new TextEncoder().encode('SQLite format 3\0'), new TextEncoder().encode('%PDF-'),
];

export function detectProtobuf(bytes: Uint8Array, fileName = ''): boolean {
  if (signatures.some(sig => sig.every((b, i) => bytes[i] === b))) return false;
  const named = /\.(?:pb|binpb)$/i.test(fileName);
  let count = 0;
  let binaryTag = false;
  for (let pos = 0; pos < bytes.length;) {
    const frame = readFrame(bytes, pos);
    if ('code' in frame) return false;
    binaryTag ||= bytes[pos] < 32 || bytes[pos] >= 127;
    pos = frame.next;
    count++;
  }
  return named ? count > 0 : count >= 2 && binaryTag;
}

function describeBytes(payload: Uint8Array): string {
  if (!payload.length) return 'Empty payload';
  const prefix = payload.subarray(0, 80);
  const partial = prefix.length < payload.length;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(prefix, { stream: partial });
    if (text && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(text)) {
      return `Possible UTF-8: ${JSON.stringify(text)}${partial ? '…' : ''}`;
    }
  } catch { /* Opaque byte strings are valid payloads. */ }
  const hex = Array.from(prefix.subarray(0, 12), b => b.toString(16).padStart(2, '0')).join(' ');
  return `Bytes: ${hex}${payload.length > 12 ? ' …' : ''}`;
}

function regionFor(bytes: Uint8Array, view: DataView, start: number, frame: Frame): ByteRegion {
  const { number, wire, tagEnd, payload, next } = frame;
  const tagLength = tagEnd - start + 1;
  const length = next - payload;
  const fields: DecodedField[] = [
    { key: 'Field number', value: String(number), offset: start, length: tagLength },
    { key: 'Wire type', value: `${wire} · ${names[wire]}`, offset: start, length: tagLength },
  ];
  function interpretation(key: string, value: string) {
    fields.push({ key, value, offset: payload, length });
  }
  let summary: string;
  if (wire === 2) {
    fields.push({ key: 'Length', value: String(length), offset: tagEnd + 1, length: payload - tagEnd - 1 });
    summary = describeBytes(bytes.subarray(payload, next));
    if (length) interpretation('Payload', summary);
  } else if (wire === 0) {
    const value = frame.scalar!;
    summary = String(value);
    interpretation('Unsigned', summary);
    interpretation('ZigZag candidate', String((value >> 1n) ^ -(value & 1n)));
  } else {
    const wide = wire === 1;
    summary = String(wide ? view.getBigUint64(payload, true) : view.getUint32(payload, true));
    interpretation('Unsigned', summary);
    interpretation(wide ? 'Double candidate' : 'Float candidate',
      String(wide ? view.getFloat64(payload, true) : view.getFloat32(payload, true)));
  }
  return {
    id: `field-${start}`, name: `#${number} · ${names[wire]}`, start, end: next - 1,
    category: 'payload', colorIndex: colors[wire], summary, fields,
  };
}

export function parseProtobuf(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  while (pos < bytes.length && regions.length < fieldLimit) {
    const frame = readFrame(bytes, pos, diagnostics);
    if ('code' in frame) {
      diagnostics.push(frame);
      break;
    }
    regions.push(regionFor(bytes, view, pos, frame));
    pos = frame.next;
  }
  const count = regions.length;
  if (pos < bytes.length) {
    if (count === fieldLimit) {
      diagnostics.push({ severity: 'warning', code: 'FIELD_LIMIT', message: 'Field display limit reached.',
        start: pos, end: bytes.length - 1 });
    }
    regions.push({
      id: 'remainder', name: 'Undecoded bytes', category: 'payload', colorIndex: 8,
      start: pos, end: bytes.length - 1, summary: diagnostics[diagnostics.length - 1].message,
    });
  }
  return {
    formatId: 'protobuf', formatName: 'Protobuf Wire', regions, diagnostics,
    summary: `${count} decoded field${count === 1 ? '' : 's'} across ${pos} of ${bytes.length} bytes.`,
    bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
