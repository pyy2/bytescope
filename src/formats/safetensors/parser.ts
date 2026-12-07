import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

const MAX_HEADER_SIZE = 100_000_000n;
const utf8 = new TextDecoder('utf-8', { fatal: true });
const dtypeBits = new Map<string, number>();
for (const [bits, names] of [
  [4, ['F4']],
  [6, ['F6_E2M3', 'F6_E3M2']],
  [8, ['BOOL', 'U8', 'I8', 'F8_E4M3', 'F8_E5M2', 'F8_E8M0', 'F8_E4M3FNUZ', 'F8_E5M2FNUZ']],
  [16, ['U16', 'I16', 'F16', 'BF16']],
  [32, ['U32', 'I32', 'F32']],
  [64, ['U64', 'I64', 'F64', 'C64']],
] as const) {
  for (const name of names) dtypeBits.set(name, bits);
}

type Span = Pick<ByteRegion, 'start' | 'end'>;

interface Member extends Span {
  key: string;
  valueStart: number;
}

function sourceField(bytes: Uint8Array, { key, valueStart, end }: Member) {
  const value = utf8.decode(bytes.subarray(valueStart, end + 1));
  return { key, value, offset: valueStart, length: end - valueStart + 1 };
}

export interface Tensor {
  name: string;
  dtype: string | null;
  shape: number[] | null;
  offsets: [number, number] | null; // half-open, relative to the data buffer
  hasOffsetPair: boolean;
  descriptor: ByteRegion;
}

export interface Coverage {
  kind: 'single' | 'overlap' | 'hole';
  region: ByteRegion;
  claims: number;
}

export interface ModelData {
  headerSize: string | null;
  dataStart: number | null;
  tensors: Tensor[];
  coverage: Coverage[];
  coveredBytes: number;
  sharedBytes: number;
  holeBytes: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasAutoMap(value: unknown) {
  // Transformers configs are sometimes serialized into a metadata string.
  if (typeof value === 'string' && value.trimStart().startsWith('{')) {
    try {
      value = JSON.parse(value);
    } catch {
      return false;
    }
  }
  const pending = [value];
  while (pending.length) {
    const node = pending.pop();
    if (!isRecord(node) && !Array.isArray(node)) continue;
    if (Object.hasOwn(node, 'auto_map')) return true;
    for (const child of Object.values(node)) {
      if (child !== null && typeof child === 'object') pending.push(child);
    }
  }
  return false;
}

function unsignedArray(bytes: Uint8Array, field: Member | undefined, value: unknown): value is number[] {
  if (!field || !Array.isArray(value) || !value.every(n => Number.isSafeInteger(n) && n >= 0)) {
    return false;
  }
  // JSON.parse can round fractional or exponent-form literals to integers.
  const tokens = bytes.subarray(field.valueStart, field.end + 1);
  return !tokens.some(b => b === 45 || b === 46 || b === 69 || b === 101);
}

function skipSpace(bytes: Uint8Array, i: number) {
  while (bytes[i] === 32 || bytes[i] === 9 || bytes[i] === 10 || bytes[i] === 13) i++;
  return i;
}

// JSON.parse has already validated the grammar. Scan the original bytes for source
// locations so escaped quotes and multibyte names do not skew hex selections.
function stringEnd(bytes: Uint8Array, i: number) {
  for (i++; bytes[i] !== 34; i++) {
    if (bytes[i] === 92) i++;
  }
  return i + 1;
}

function* members(bytes: Uint8Array, objectStart: number): Generator<Member> {
  let i = skipSpace(bytes, objectStart + 1);
  while (bytes[i] !== 125) {
    const start = i;
    const keyEnd = stringEnd(bytes, i);
    const key: string = JSON.parse(utf8.decode(bytes.subarray(i, keyEnd)));
    const valueStart = skipSpace(bytes, skipSpace(bytes, keyEnd) + 1);
    let depth = 0;
    i = valueStart;
    while (i < bytes.length) {
      const b = bytes[i];
      if (depth === 0 && (b === 44 || b === 125)) break;
      if (b === 34) {
        i = stringEnd(bytes, i);
        continue;
      }
      if (b === 91 || b === 123) depth++;
      if (b === 93 || b === 125) depth--;
      i++;
    }
    let end = i - 1;
    while (bytes[end] <= 32) end--;
    yield { key, start, valueStart, end };
    if (bytes[i] === 125) return;
    i = skipSpace(bytes, i + 1);
  }
}

function report(list: FormatDiagnostic[], code: string, message: string, range?: Span, severity: FormatDiagnostic['severity'] = 'error') {
  list.push({ severity, code, message, start: range?.start, end: range?.end });
}

// Keep integer previews lossless and use explicit endianness even for unaligned tensors.
function sampleValue(view: DataView, at: number, dtype: string) {
  switch (dtype) {
    case 'BOOL': return Boolean(view.getUint8(at));
    case 'U8': return view.getUint8(at);
    case 'I8': return view.getInt8(at);
    case 'U16': return view.getUint16(at, true);
    case 'I16': return view.getInt16(at, true);
    case 'U32': return view.getUint32(at, true);
    case 'I32': return view.getInt32(at, true);
    case 'U64': return view.getBigUint64(at, true);
    case 'I64': return view.getBigInt64(at, true);
    case 'F32': return view.getFloat32(at, true);
    case 'F64': return view.getFloat64(at, true);
    case 'C64': return `(${view.getFloat32(at, true)}, ${view.getFloat32(at + 4, true)}i)`;
    case 'BF16':
    case 'F16': {
      const word = view.getUint16(at, true);
      const fractionBits = dtype === 'F16' ? 10 : 7;
      const bias = dtype === 'F16' ? 15 : 127;
      const exponent = (word & 0x7fff) >> fractionBits;
      const fraction = (word % 2 ** fractionBits) / 2 ** fractionBits;
      const sign = word & 0x8000 ? -1 : 1;
      if (exponent === 2 * bias + 1) return fraction ? NaN : sign * Infinity;
      return sign * (exponent ? 1 + fraction : fraction) * 2 ** ((exponent || 1) - bias);
    }
  }
}

function preview(view: DataView, span: Span, tensor: Tensor, origin: number): DecodedField[] {
  const dtype = tensor.dtype ?? '';
  const width = (dtypeBits.get(dtype) ?? 0) / 8;
  const fields: DecodedField[] = [];
  if (!width || !Number.isInteger(width)) return fields;
  // A coverage run can start midway through an element after an overlap.
  let index = Math.ceil((span.start - origin) / width);
  for (let at = origin + index * width; at + width - 1 <= span.end && fields.length < 8; at += width) {
    const value = sampleValue(view, at, dtype);
    if (value === undefined) break;
    fields.push({ key: `[${index++}]`, value: Object.is(value, -0) ? '-0' : String(value), offset: at, length: width });
  }
  return fields;
}

const holeMarkers = [
  ['ELF', [0x7f, 0x45, 0x4c, 0x46]], ['DOS/PE (MZ)', [0x4d, 0x5a]],
  ['Mach-O 64 LE', [0xcf, 0xfa, 0xed, 0xfe]], ['WebAssembly', [0, 0x61, 0x73, 0x6d]],
  ...[2, 3, 4, 5].map(version => [`pickle protocol ${version}`, [0x80, version]] as const),
] as const;

function inspectHole(bytes: Uint8Array, span: Span, diagnostics: FormatDiagnostic[]) {
  const hole = bytes.subarray(span.start, span.end + 1);
  // Report the first occurrence of each marker in each hole. A prefix alone is heuristic.
  for (const [label, marker] of holeMarkers) {
    // Anchor on the last byte to skip zero padding efficiently for WebAssembly.
    const anchor = marker[marker.length - 1];
    for (let end = hole.indexOf(anchor, marker.length - 1); end >= 0; end = hole.indexOf(anchor, end + 1)) {
      const i = end + 1 - marker.length;
      if (!marker.every((b, j) => hole[i + j] === b)) continue;
      const start = span.start + i;
      report(diagnostics, 'EMBEDDED_SIGNATURE', `${label} signature in unclaimed data.`,
        { start, end: start + marker.length - 1 }, 'warning');
      break;
    }
  }
}

function sizeMatches(shape: number[], bits: number, byteCount: number) {
  const empty = shape.includes(0);
  const expected = BigInt(byteCount) * 8n;
  // Empty tensors still need representable strides in their nonzero dimensions.
  const limit = empty ? (1n << 64n) - 1n : expected;
  let product = BigInt(bits);
  for (const dimension of shape) {
    if (dimension !== 0) product *= BigInt(dimension);
    if (product > limit) return false;
  }
  return empty ? byteCount === 0 : product === expected;
}

function readTensor(bytes: Uint8Array, member: Member, value: unknown, descriptor: ByteRegion,
  length: number, diagnostics: FormatDiagnostic[]): Tensor {
  const tensor: Tensor = { name: member.key, dtype: null, shape: null, offsets: null, hasOffsetPair: false, descriptor };
  if (!isRecord(value)) {
    report(diagnostics, 'INVALID_DESCRIPTOR', `${tensor.name} needs a tensor descriptor object.`, member);
    return tensor;
  }

  const fields = new Map<string, Member>();
  for (const field of members(bytes, member.valueStart)) {
    if (fields.has(field.key)) {
      report(diagnostics, 'DUPLICATE_FIELD', `${tensor.name} repeats field ${field.key}.`, field);
    }
    fields.set(field.key, field);
  }
  const dtype = value.dtype;
  const bits = typeof dtype === 'string' ? dtypeBits.get(dtype) : undefined;
  if (typeof dtype === 'string') tensor.dtype = dtype;
  if (!bits) report(diagnostics, 'INVALID_DTYPE', `${tensor.name} has an unknown or missing dtype.`, fields.get('dtype') ?? member);

  if (unsignedArray(bytes, fields.get('shape'), value.shape)) {
    tensor.shape = value.shape;
  } else {
    report(diagnostics, 'INVALID_SHAPE', `${tensor.name} needs an array of nonnegative integer dimensions.`, fields.get('shape') ?? member);
  }

  const pair = value.data_offsets;
  const offsetField = fields.get('data_offsets') ?? member;
  const pairPresent = unsignedArray(bytes, fields.get('data_offsets'), pair) && pair.length === 2;
  tensor.hasOffsetPair = pairPresent;
  if (pairPresent && pair[0] <= pair[1]) {
    tensor.offsets = [pair[0], pair[1]];
    if (pair[1] > length) {
      report(diagnostics, 'OUT_OF_BOUNDS', `${tensor.name} declares [${pair.join(', ')}) in a ${length}-byte buffer.`,
        { start: offsetField.valueStart, end: offsetField.end });
    }
    if (bits && tensor.shape && !sizeMatches(tensor.shape, bits, pair[1] - pair[0])) {
      report(diagnostics, 'SIZE_MISMATCH', `${tensor.name}'s shape and dtype do not fit its ${pair[1] - pair[0]} declared bytes.`, offsetField);
    }
  } else {
    report(diagnostics, 'INVALID_OFFSETS', `${tensor.name} needs an ordered pair of nonnegative integer offsets.`, offsetField);
  }

  descriptor.fields = ['dtype', 'shape', 'data_offsets'].flatMap(key => {
    const field = fields.get(key);
    return field ? [sourceField(bytes, field)] : [];
  });
  return tensor;
}

function auditBuffer(bytes: Uint8Array, data: ModelData, base: number, diagnostics: FormatDiagnostic[]) {
  const length = bytes.length - base;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const events: { at: number; tensor: Tensor; opening: boolean }[] = [];
  for (const tensor of data.tensors) {
    if (!tensor.offsets) continue;
    const [start, end] = tensor.offsets;
    if (start < end && start < length) {
      events.push({ at: start, tensor, opening: true }, { at: Math.min(end, length), tensor, opening: false });
    }
  }

  events.sort((a, b) => a.at - b.at);
  const owners = new Set<Tensor>();
  let cursor = 0;
  function addRun(end: number) {
    if (cursor === end) return;
    const kind = owners.size === 0 ? 'hole' : owners.size === 1 ? 'single' : 'overlap';
    const owner = kind === 'single' ? owners.values().next().value : undefined;
    const span = { start: base + cursor, end: base + end - 1 };
    const size = end - cursor;
    const range = `buffer bytes [${cursor}, ${end}).`;
    const name = owner?.name ?? (kind === 'hole' ? 'Unclaimed bytes' : 'Overlapping tensors');
    const summary = owner ? `${name} occupies ${range}` : `${owners.size} tensors claim ${range}`;
    const region: ByteRegion = {
      ...span, id: `buffer-${cursor}`, name, summary,
      category: kind === 'hole' ? 'padding' : 'payload',
      colorIndex: owner?.descriptor.colorIndex ?? (kind === 'hole' ? 8 : 5),
      fields: owner?.offsets ? preview(view, span, owner, base + owner.offsets[0]) : undefined,
    };
    if (kind === 'hole') {
      data.holeBytes += size;
      report(diagnostics, 'BUFFER_HOLE', summary, span);
      inspectHole(bytes, span, diagnostics);
    } else if (kind === 'overlap') {
      data.sharedBytes += size;
      report(diagnostics, 'BUFFER_OVERLAP', summary, span);
    }
    data.coverage.push({ kind, region, claims: owners.size });
    cursor = end;
  }
  for (const event of events) {
    addRun(event.at);
    if (event.opening) owners.add(event.tensor);
    else owners.delete(event.tensor);
  }
  addRun(length);
  data.coveredBytes = length - data.holeBytes;

  // Empty tensors may share a boundary but cannot sit inside another tensor.
  const boundaries = new Set(data.coverage.map(run => run.region.start - base));
  boundaries.add(length);
  for (const tensor of data.tensors) {
    if (!tensor.offsets) continue;
    const [start, end] = tensor.offsets;
    if (start === end && end <= length && !boundaries.has(start)) {
      report(diagnostics, 'INVALID_OFFSETS', `${tensor.name}'s empty range is outside the tensor boundaries.`, tensor.descriptor);
    }
  }
}

export function parseSafeTensors(bytes: Uint8Array): ParsedFile {
  const data: ModelData = {
    headerSize: null, dataStart: null, tensors: [], coverage: [],
    coveredBytes: 0, sharedBytes: 0, holeBytes: 0,
  };
  const result: ParsedFile = {
    formatId: 'safetensors', formatName: 'SafeTensors Model',
    summary: 'Incomplete SafeTensors header.', regions: [], diagnostics: [], bloat: [], data,
  };
  function add(region: ByteRegion) {
    result.regions.push(region);
    result.bloat.push({
      label: region.name, bytes: region.end - region.start + 1,
      colorIndex: region.colorIndex, regionId: region.id,
    });
  }
  function stop(code: string, message: string, span?: Span) {
    report(result.diagnostics, code, message, span);
    result.summary = message;
    return result;
  }

  const prefix: ByteRegion = {
    id: 'length', name: 'Header length', start: 0, end: Math.min(7, bytes.length - 1),
    category: 'header', colorIndex: 1, summary: 'Little-endian uint64 JSON header size.',
  };
  if (bytes.length) add(prefix);
  if (bytes.length < 8) {
    return stop('TRUNCATED_LENGTH', 'The header length requires eight bytes.', bytes.length ? prefix : undefined);
  }

  const size = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
  data.headerSize = String(size);
  prefix.fields = [{ key: 'header_size', value: String(size), offset: 0, length: 8 }];
  if (size > MAX_HEADER_SIZE) {
    return stop('HEADER_TOO_LARGE', `The declared ${size}-byte header exceeds the 100,000,000-byte limit.`, prefix);
  }
  if (size < 2n) return stop('INVALID_HEADER_SIZE', 'A JSON object needs at least two bytes.', prefix);

  const base = 8 + Number(size);
  const header: ByteRegion = {
    id: 'header', name: 'JSON header', start: 8, end: Math.min(base, bytes.length) - 1,
    category: 'metadata', colorIndex: 2, summary: 'Tensor descriptors and optional model metadata.',
    children: [],
  };
  if (bytes.length > 8) add(header);
  if (base > bytes.length) {
    return stop('TRUNCATED_HEADER', `The header declares ${size} bytes. Only ${bytes.length - 8} are available.`, prefix);
  }
  if (bytes[8] !== 123) {
    return stop('INVALID_HEADER', 'The UTF-8 JSON object must begin with an opening brace.', { start: 8, end: 8 });
  }

  let finalBrace = base - 1;
  while (bytes[finalBrace] === 32) finalBrace--;
  let object: Record<string, unknown>;
  try {
    object = JSON.parse(utf8.decode(bytes.subarray(8, finalBrace + 1)));
  } catch {
    return stop('INVALID_HEADER', 'The declared header is not a valid UTF-8 JSON object.', header);
  }
  if (bytes[finalBrace] !== 125) {
    return stop('INVALID_PADDING', 'Only space bytes may pad the JSON header.', { start: finalBrace, end: finalBrace });
  }

  const entries = new Map<string, Member>();
  for (const member of members(bytes, 8)) {
    const name = member.key;
    if (entries.has(name)) {
      // JSON.parse retains only the last declaration. An audit would misattribute bytes.
      return stop('DUPLICATE_NAME', `Repeated key ${name} makes the tensor map ambiguous.`, member);
    }
    entries.set(name, member);
  }
  data.dataStart = base;
  for (const member of entries.values()) {
    const name = member.key;
    const value = object[name];
    if (name === '__metadata__') {
      const metadata: ByteRegion = {
        id: 'metadata', name: 'Model metadata', start: member.start, end: member.end,
        colorIndex: 2, category: 'metadata', summary: 'Application-defined string metadata.',
      };
      if (isRecord(value)) {
        const keys = new Set<string>();
        metadata.fields = [];
        for (const field of members(bytes, member.valueStart)) {
          if (keys.has(field.key)) {
            report(result.diagnostics, 'DUPLICATE_FIELD', `Model metadata repeats key ${field.key}.`, field);
          }
          keys.add(field.key);
          const decoded = sourceField(bytes, field);
          const entry: unknown = JSON.parse(decoded.value);
          if (typeof entry !== 'string') {
            report(result.diagnostics, 'INVALID_METADATA', 'Model metadata values must be strings.', field);
          }
          if (field.key === 'auto_map' || hasAutoMap(entry)) {
            report(result.diagnostics, 'AUTO_MAP_HOOK', 'Model metadata contains an auto_map custom-code reference. Review the model configuration before enabling remote code.', field, 'warning');
          }
          if (typeof entry === 'string') decoded.value = entry;
          metadata.fields.push(decoded);
        }
      } else {
        report(result.diagnostics, 'INVALID_METADATA', 'Model metadata must be a string-to-string map.', member);
      }
      header.children!.push(metadata);
      continue;
    }
    const index = data.tensors.length;
    const descriptor: ByteRegion = {
      id: `descriptor-${index}`, name, start: member.start, end: member.end,
      colorIndex: ([3, 4, 6, 7] as const)[index % 4], category: 'index',
      summary: `Storage declaration for tensor ${name}.`,
    };
    header.children!.push(descriptor);
    data.tensors.push(readTensor(bytes, member, value, descriptor, bytes.length - base, result.diagnostics));
  }
  auditBuffer(bytes, data, base, result.diagnostics);
  for (const run of data.coverage) add(run.region);
  result.summary = `${data.tensors.length} tensors · ${size} header bytes · ${data.coveredBytes} of ${bytes.length - base} buffer bytes claimed.`;
  return result;
}

const otherSignatures = [
  [0x89, 0x50, 0x4e, 0x47], [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65], [0, 0x61, 0x73, 0x6d],
  [0x25, 0x50, 0x44, 0x46], [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8],
  [0x7f, 0x45, 0x4c, 0x46],
];

export function detectSafeTensors(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.length < 10 || bytes[8] !== 123) return false;
  const named = /\.safetensors$/i.test(fileName ?? '');
  if (!named && otherSignatures.some(signature => signature.every((b, i) => bytes[i] === b))) return false;
  const parsed = parseSafeTensors(bytes);
  const data = parsed.data as ModelData;
  if (data.dataStart === null) return false;
  if (!data.tensors.length || !named) {
    return (named || data.tensors.length > 0) && !parsed.diagnostics.some(d => d.severity === 'error');
  }
  // Recognize a named checkpoint whose storage declarations need forensic inspection.
  return data.tensors.some(tensor =>
    tensor.dtype !== null && dtypeBits.has(tensor.dtype) && tensor.shape !== null && tensor.hasOffsetPair
  );
}
