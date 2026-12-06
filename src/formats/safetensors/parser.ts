import type { ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';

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

interface Span {
  start: number;
  end: number; // inclusive file offsets
}

interface Member extends Span {
  key: string;
  valueStart: number;
}

export interface Tensor {
  name: string;
  dtype: string | null;
  shape: number[] | null;
  offsets: [number, number] | null; // half-open, relative to the data buffer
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

function unsignedArray(bytes: Uint8Array, field: Member | undefined, value: unknown): value is number[] {
  if (!field || !Array.isArray(value) || !value.every(n => Number.isSafeInteger(n) && n >= 0)) {
    return false;
  }
  // JSON.parse can round fractional or exponent-form literals to integers.
  for (let i = field.valueStart; i <= field.end; i++) {
    const b = bytes[i];
    if (b === 45 || b === 46 || b === 69 || b === 101) return false;
  }
  return true;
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

function report(list: FormatDiagnostic[], code: string, message: string, range?: Span) {
  list.push({ severity: 'error', code, message, start: range?.start, end: range?.end });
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

function readTensor(
  bytes: Uint8Array,
  value: unknown,
  member: Member,
  descriptor: ByteRegion,
  diagnostics: FormatDiagnostic[],
): Tensor {
  const tensor: Tensor = { name: member.key, dtype: null, shape: null, offsets: null, descriptor };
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
  if (unsignedArray(bytes, fields.get('data_offsets'), pair) && pair.length === 2 && pair[0] <= pair[1]) {
    tensor.offsets = [pair[0], pair[1]];
    if (bits && tensor.shape && !sizeMatches(tensor.shape, bits, pair[1] - pair[0])) {
      report(diagnostics, 'SIZE_MISMATCH', `${tensor.name}'s shape and dtype do not fit its ${pair[1] - pair[0]} declared bytes.`, offsetField);
    }
  } else {
    report(diagnostics, 'INVALID_OFFSETS', `${tensor.name} needs an ordered pair of nonnegative integer offsets.`, offsetField);
  }

  descriptor.fields = ['dtype', 'shape', 'data_offsets'].flatMap(key => {
    const field = fields.get(key);
    if (!field) return [];
    return [{
      key,
      value: utf8.decode(bytes.subarray(field.valueStart, field.end + 1)),
      offset: field.valueStart,
      length: field.end - field.valueStart + 1,
    }];
  });
  return tensor;
}

function auditBuffer(data: ModelData, base: number, length: number, diagnostics: FormatDiagnostic[]) {
  const events: { at: number; tensor: Tensor; opening: boolean }[] = [];
  for (const tensor of data.tensors) {
    if (!tensor.offsets) continue;
    const [start, end] = tensor.offsets;
    if (end > length) {
      const field = tensor.descriptor.fields?.find(f => f.key === 'data_offsets');
      const span = field?.offset !== undefined && field.length
        ? { start: field.offset, end: field.offset + field.length - 1 }
        : tensor.descriptor;
      report(diagnostics, 'OUT_OF_BOUNDS', `${tensor.name} declares [${start}, ${end}) in a ${length}-byte buffer.`, span);
    }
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
    let name = owner?.name ?? '';
    let summary = `${name} occupies buffer bytes [${cursor}, ${end}).`;
    let color: ColorIndex = owner?.descriptor.colorIndex ?? 1;
    if (kind === 'hole') {
      name = 'Unclaimed bytes';
      summary = `No tensor claims buffer bytes [${cursor}, ${end}).`;
      color = 8;
      data.holeBytes += size;
      report(diagnostics, 'BUFFER_HOLE', summary, span);
    } else {
      data.coveredBytes += size;
      if (kind === 'overlap') {
        name = 'Overlapping tensors';
        summary = `${owners.size} tensors claim buffer bytes [${cursor}, ${end}).`;
        color = 5;
        data.sharedBytes += size;
        report(diagnostics, 'BUFFER_OVERLAP', summary, span);
      }
    }
    const region: ByteRegion = {
      ...span,
      id: `buffer-${cursor}`,
      name,
      summary,
      category: kind === 'hole' ? 'padding' : 'payload',
      colorIndex: color,
      fields: kind === 'single' ? owner?.descriptor.fields : undefined,
    };
    data.coverage.push({ kind, region, claims: owners.size });
    cursor = end;
  }
  for (const event of events) {
    addRun(event.at);
    if (event.opening) owners.add(event.tensor);
    else owners.delete(event.tensor);
  }
  addRun(length);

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

  const prefix: ByteRegion = {
    id: 'length', name: 'Header length', start: 0, end: Math.min(7, bytes.length - 1),
    category: 'header', colorIndex: 1, summary: 'Little-endian uint64 JSON header size.',
  };
  if (bytes.length) add(prefix);
  if (bytes.length < 8) {
    report(result.diagnostics, 'TRUNCATED_LENGTH', 'The header length requires eight bytes.', bytes.length ? prefix : undefined);
    return result;
  }

  const size = new DataView(bytes.buffer, bytes.byteOffset, 8).getBigUint64(0, true);
  data.headerSize = String(size);
  prefix.fields = [{ key: 'header_size', value: String(size), offset: 0, length: 8 }];
  if (size < 2n || size > MAX_HEADER_SIZE) {
    report(result.diagnostics, 'INVALID_HEADER_SIZE', `Declared JSON length ${size} is outside the supported range of 2–100,000,000 bytes.`, prefix);
    return result;
  }

  const base = 8 + Number(size);
  const header: ByteRegion = {
    id: 'header', name: 'JSON header', start: 8, end: Math.min(base, bytes.length) - 1,
    category: 'metadata', colorIndex: 2, summary: 'Tensor descriptors and optional model metadata.',
    children: [],
  };
  if (bytes.length > 8) add(header);
  if (base > bytes.length) {
    report(result.diagnostics, 'TRUNCATED_HEADER', `The header declares ${size} bytes. Only ${bytes.length - 8} are available.`, prefix);
    return result;
  }
  result.summary = 'Invalid SafeTensors header.';
  if (bytes[8] !== 123) {
    report(result.diagnostics, 'INVALID_HEADER', 'The UTF-8 JSON object must begin with an opening brace.', { start: 8, end: 8 });
    return result;
  }

  let object: Record<string, unknown>;
  try {
    object = JSON.parse(utf8.decode(bytes.subarray(8, base)));
  } catch {
    report(result.diagnostics, 'INVALID_HEADER', 'The declared header is not a valid UTF-8 JSON object.', header);
    return result;
  }
  let finalBrace = base - 1;
  while (bytes[finalBrace] === 32) finalBrace--;
  if (bytes[finalBrace] !== 125) {
    report(result.diagnostics, 'INVALID_PADDING', 'Only space bytes may pad the JSON header.', { start: finalBrace, end: finalBrace });
    return result;
  }

  const entries = new Map<string, Member>();
  for (const member of members(bytes, 8)) {
    const name = member.key;
    if (entries.has(name)) {
      report(result.diagnostics, 'DUPLICATE_NAME', `Repeated key ${name} makes the tensor map ambiguous.`, member);
      // JSON.parse retains only the last declaration. An audit would misattribute bytes.
      return result;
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
      if (isRecord(value) && Object.values(value).every(v => typeof v === 'string')) {
        const keys = new Set<string>();
        metadata.fields = [];
        for (const field of members(bytes, member.valueStart)) {
          if (keys.has(field.key)) {
            report(result.diagnostics, 'DUPLICATE_FIELD', `Model metadata repeats key ${field.key}.`, field);
          }
          keys.add(field.key);
          metadata.fields.push({
            key: field.key,
            value: String(value[field.key]),
            offset: field.valueStart,
            length: field.end - field.valueStart + 1,
          });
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
    data.tensors.push(readTensor(bytes, value, member, descriptor, result.diagnostics));
  }
  auditBuffer(data, base, bytes.length - base, result.diagnostics);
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
  if (!data.tensors.length) return named && !parsed.diagnostics.length;
  if (!named) return parsed.diagnostics.length === 0;
  // Recognize a named checkpoint whose storage declarations need forensic inspection.
  return data.tensors.some(tensor =>
    tensor.dtype !== null && dtypeBits.has(tensor.dtype) && tensor.shape !== null &&
    tensor.descriptor.fields?.some(field => field.key === 'data_offsets')
  );
}
