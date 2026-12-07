import type { BloatSlice, ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

// GGUF metadata type codes index this table of wire names, widths and readers.
const kvTypes = [
  ['UINT8', 1, 'getUint8'], ['INT8', 1, 'getInt8'], ['UINT16', 2, 'getUint16'], ['INT16', 2, 'getInt16'],
  ['UINT32', 4, 'getUint32'], ['INT32', 4, 'getInt32'], ['FLOAT32', 4, 'getFloat32'], ['BOOL', 1, 'getUint8'],
  ['STRING', 0, null], ['ARRAY', 0, null], ['UINT64', 8, 'getBigUint64'], ['INT64', 8, 'getBigInt64'],
  ['FLOAT64', 8, 'getFloat64'],
] as const;
const decoder = new TextDecoder();
const uint64Max = (1n << 64n) - 1n;
const templateIndicators = ['__subclasses__', '__globals__', '__builtins__', 'popen', 'Popen', 'os.system'];

// GGML storage is measured in complete blocks along the first (contiguous) dimension.
const encodings: Record<number, [name: string, elements: number, bytes: number]> = {
  0: ['F32', 1, 4],      1: ['F16', 1, 2],
  2: ['Q4_0', 32, 18],   3: ['Q4_1', 32, 20],
  6: ['Q5_0', 32, 22],   7: ['Q5_1', 32, 24],
  8: ['Q8_0', 32, 34],   9: ['Q8_1', 32, 36],
  10: ['Q2_K', 256, 84], 11: ['Q3_K', 256, 110],
  12: ['Q4_K', 256, 144], 13: ['Q5_K', 256, 176],
  14: ['Q6_K', 256, 210], 15: ['Q8_K', 256, 292],
  24: ['I8', 1, 1], 25: ['I16', 1, 2], 26: ['I32', 1, 4], 27: ['I64', 1, 8],
  28: ['F64', 1, 8], 30: ['BF16', 1, 2],
};

interface Metadata {
  id: string;
  key: string;
  type: string;
  value: string;
}

export interface Tensor {
  id: string;
  name: string;
  dimensions: bigint[];
  type: string;
  offset: bigint;
  offsetField: number;
  size?: bigint;
  payloadId?: string;
}

export interface GgufData {
  version?: number;
  littleEndian: boolean;
  alignment: number;
  dataStart?: number;
  metadata: Metadata[];
  tensors: Tensor[];
}

export function readFloat16(view: DataView, offset: number, little: boolean) {
  const bits = view.getUint16(offset, little);
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 31;
  const fraction = bits & 1023;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

// Each decoded sample keeps its physical byte lane. A Q4_K byte contributes
// one low and one high nibble to groups 32 logical weights apart.
export function decodeBlock(type: string, view: DataView, little: boolean) {
  const weights: { index: number; lane: number; value: number }[] = [];
  if (view.byteLength < 2) return weights;
  if (type === 'F16') {
    for (let lane = 0; lane + 1 < view.byteLength; lane += 2) {
      weights.push({ index: lane / 2, lane, value: readFloat16(view, lane, little) });
    }
    return weights;
  }
  const d = readFloat16(view, 0, little);
  if (type === 'Q8_0') {
    for (let lane = 2; lane < view.byteLength; lane++) {
      weights.push({ index: lane - 2, lane, value: d * view.getInt8(lane) });
    }
  } else if (type === 'Q4_K' && view.byteLength > 16) {
    const dmin = readFloat16(view, 2, little);
    const scales = (i: number) => view.getUint8(4 + i);
    for (let group = 0; group < 8; group++) {
      const sc = group < 4 ? scales(group) & 63 : (scales(group + 4) & 15) | ((scales(group - 4) >> 6) << 4);
      const min = group < 4 ? scales(group + 4) & 63 : (scales(group + 4) >> 4) | ((scales(group) >> 6) << 4);
      for (let i = 0; i < 32; i++) {
        const lane = 16 + 32 * Math.floor(group / 2) + i;
        if (lane >= view.byteLength) break;
        const quant = (view.getUint8(lane) >> (4 * (group % 2))) & 15;
        weights.push({ index: group * 32 + i, lane, value: d * sc * quant - dmin * min });
      }
    }
  }
  return weights;
}

export function detectGguf(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[0] === 0x47 && bytes[1] === 0x47 && bytes[2] === 0x55 && bytes[3] === 0x46;
}

class ParseIssue extends Error {
  constructor(readonly code: string, message: string, readonly offset: number, readonly length = 1) {
    super(message);
  }
}

class Reader {
  pos = 0;
  little = true;
  private variableItemsLeft = 2_000_000;
  readonly view: DataView;

  constructor(readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  take(size: number): number {
    const start = this.pos;
    if (size > this.bytes.length - start) {
      throw new ParseIssue('TRUNCATED_FIELD', `Expected ${size} bytes at offset ${start}, found ${this.bytes.length - start}.`, start, size);
    }
    this.pos += size;
    return start;
  }

  u32(): number {
    return this.view.getUint32(this.take(4), this.little);
  }

  u64(): bigint {
    return this.view.getBigUint64(this.take(8), this.little);
  }

  count(): number {
    const value = this.u64();
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new ParseIssue('OVERSIZED_COUNT', `Declared length or count ${value} exceeds the addressable range.`, this.pos - 8, 8);
    }
    return Number(value);
  }

  string(previewBytes: number): string {
    const size = this.count();
    const start = this.take(size);
    if (previewBytes === 0) return '';
    const end = start + Math.min(size, previewBytes);
    const text = decoder.decode(this.bytes.subarray(start, end));
    return size > previewBytes ? text + '…' : text;
  }

  type(): number {
    const type = this.u32();
    if (type >= kvTypes.length) {
      throw new ParseIssue('UNKNOWN_KV_TYPE', `Unknown metadata type ${type}. Its width is unspecified.`, this.pos - 4, 4);
    }
    return type;
  }

  value(type: number, depth = 0, preview = true): string {
    if (type === 8) return this.string(preview ? 160 : 0);
    const [, width, get] = kvTypes[type];
    if (!get) {
      if (depth >= 8) {
        throw new ParseIssue('ARRAY_DEPTH_LIMIT', 'Array nesting exceeds the inspection limit of eight levels.', this.pos - 4, 4);
      }
      const itemType = this.type();
      const [label, itemWidth] = kvTypes[itemType];
      const count = this.count();
      // Fixed-width tails skip in one read. Variable-width tails still need framing.
      if (!itemWidth) this.variableItemsLeft -= count;
      if (this.variableItemsLeft < 0) {
        throw new ParseIssue('ARRAY_ITEM_LIMIT', 'Variable-length arrays exceed the inspection budget of two million items.', this.pos - 8, 8);
      }
      const shown = preview ? Math.min(count, 4) : 0;
      const walked = itemWidth ? shown : count;
      const items: string[] = [];
      for (let i = 0; i < walked; i++) {
        const item = this.value(itemType, depth + 1, i < shown);
        if (i < shown) items.push(item);
      }
      const tail = this.take((count - walked) * itemWidth);
      if (itemType === 7) {
        const bad = this.bytes.subarray(tail, this.pos).findIndex(byte => byte > 1);
        if (bad >= 0) throw new ParseIssue('INVALID_BOOL', 'Expected a boolean byte of zero or one.', tail + bad);
      }
      if (!preview) return '';
      if (shown < count) items.push('…');
      const shape = `${label}[${count}]`;
      return items.length ? `${shape} · ${items.join(', ')}` : shape;
    }

    const start = this.take(width);
    const value = this.view[get](start, this.little);
    if (type !== 7) return String(value);
    if (value !== 0 && value !== 1) throw new ParseIssue('INVALID_BOOL', `Invalid boolean byte ${value}.`, start);
    return String(value === 1);
  }
}

function field(key: string, value: string | number | bigint, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

type Report = (code: string, message: string, start: number, length: number, severity?: FormatDiagnostic['severity']) => void;

// Match ASCII identifier boundaries on the wire so UTF-8 and preview truncation
// cannot shift evidence offsets. Keep the first occurrence of each indicator.
function scanTemplate(bytes: Uint8Array, start: number, report: Report) {
  function identifier(byte: number) {
    return byte === 95 || (byte >= 48 && byte <= 57) ||
      (byte >= 65 && byte <= 90) || (byte >= 97 && byte <= 122);
  }
  for (const token of templateIndicators) {
    const first = token.charCodeAt(0);
    for (let i = bytes.indexOf(first); i >= 0; i = bytes.indexOf(first, i + 1)) {
      if (identifier(bytes[i - 1]) || identifier(bytes[i + token.length])) continue;
      let j = 1;
      while (j < token.length && bytes[i + j] === token.charCodeAt(j)) j++;
      if (j !== token.length) continue;
      report('CHAT_TEMPLATE_SSTI', `Literal ${token} in tokenizer.chat_template warrants review for CVE-2024-34359.`,
        start + i, token.length, 'warning');
      break;
    }
  }
}

function readMetadata(reader: Reader, data: GgufData, regions: ByteRegion[], report: Report) {
  const start = reader.pos;
  const key = reader.string(512);
  const typeStart = reader.pos;
  const type = reader.type();
  const valueStart = reader.pos;
  const value = reader.value(type);
  const entry = { id: `kv-${data.metadata.length}`, key, type: kvTypes[type][0], value };
  data.metadata.push(entry);
  const fields = [
    field('Key length', typeStart - start - 8, start, 8),
    field('Key', key, start, typeStart - start),
    field('Value type', entry.type, typeStart, 4),
  ];
  if (type === 9) {
    fields.push(field('Element type', kvTypes[reader.view.getUint32(valueStart, reader.little)][0], valueStart, 4));
    fields.push(field('Array length', reader.view.getBigUint64(valueStart + 4, reader.little), valueStart + 4, 8));
  } else if (type === 8) {
    fields.push(field('String byte length', reader.pos - valueStart - 8, valueStart, 8));
  }
  fields.push(field('Value', value, valueStart, reader.pos - valueStart));
  regions.push({
    id: entry.id, name: key, category: 'metadata', colorIndex: 2, start, end: reader.pos - 1,
    summary: `${entry.type} · ${value}`, fields,
  });
  if (key === 'tokenizer.chat_template') {
    if (type === 8) scanTemplate(reader.bytes.subarray(valueStart + 8, reader.pos), valueStart + 8, report);
    else report('CHAT_TEMPLATE_TYPE', 'Expected a STRING chat template.', typeStart, 4, 'warning');
  }
  if (key === 'general.alignment') {
    const alignment = Number(value);
    if (type !== 4 || alignment === 0 || alignment % 8 !== 0) {
      throw new ParseIssue('INVALID_ALIGNMENT', 'Alignment must be a positive UINT32 multiple of eight.', typeStart, reader.pos - typeStart);
    }
    data.alignment = alignment;
  }
}

function readTensor(reader: Reader, data: GgufData, regions: ByteRegion[], report: Report) {
  const start = reader.pos;
  const name = reader.string(64);
  const rankStart = reader.pos;
  const rank = reader.u32();
  if (rank < 1 || rank > 4) {
    throw new ParseIssue('INVALID_RANK', `${name} has ${rank} dimensions. GGML supports one to four.`, rankStart, 4);
  }
  let elements = 1n;
  const dimensions: bigint[] = [];
  const axes: DecodedField[] = [];
  for (let axis = 0; axis < rank; axis++) {
    const at = reader.pos;
    const dimension = reader.u64();
    const product = elements * dimension;
    if (elements <= uint64Max && product > uint64Max) {
      report('DIMENSION_OVERFLOW', `Axis ${axis} makes the element count of ${name} exceed uint64.`, at, 8);
    }
    elements = product;
    dimensions.push(dimension);
    axes.push(field(`Dimension ${axis}`, dimension, at, 8));
  }
  const typeStart = reader.pos;
  const typeCode = reader.u32();
  const encoding = encodings[typeCode];
  const type = encoding?.[0] ?? `GGML type ${typeCode}`;
  const offsetField = reader.pos;
  const offset = reader.u64();
  const id = `tensor-${data.tensors.length}`;
  const tensor: Tensor = { id, name, dimensions, type, offset, offsetField };
  if (!encoding) {
    report('UNKNOWN_ENCODING', `Storage width is unknown for GGML type ${typeCode}.`, typeStart, 4, 'warning');
  } else if (dimensions.includes(0n) || dimensions[0] % BigInt(encoding[1]) !== 0n) {
    report('INVALID_SHAPE', `${name} needs positive dimensions and whole ${encoding[1]}-element blocks per row.`, rankStart + 4, rank * 8);
  } else {
    tensor.size = elements / BigInt(encoding[1]) * BigInt(encoding[2]);
    if (elements <= uint64Max && tensor.size > uint64Max) {
      report('STORAGE_SIZE_OVERFLOW', `${name} requires more than UINT64_MAX encoded bytes.`, typeStart, 4);
    }
  }

  regions.push({
    id, name, start, end: reader.pos - 1, category: 'index', colorIndex: 3,
    summary: `${type} · ${dimensions.join(' × ')} · offset +${offset} from tensor data`,
    fields: [
      field('Tensor name', name, start, rankStart - start),
      field('Rank', rank, rankStart, 4),
      ...axes,
      field('GGML type', `${type} (${typeCode})`, typeStart, 4),
      field('Relative offset', offset, offsetField, 8),
    ],
  });
  data.tensors.push(tensor);
}

function mapStorage(bytes: Uint8Array, directoryEnd: number, data: GgufData, regions: ByteRegion[], report: Report) {
  const align = (offset: number) => Math.ceil(offset / data.alignment) * data.alignment;
  const base = align(directoryEnd);
  data.dataStart = base;

  function padding(start: number, stop: number) {
    if (start >= stop) return;
    regions.push({
      id: `pad-${start}`, name: 'Alignment padding', category: 'padding', colorIndex: 6,
      start, end: stop - 1, summary: `Padding to a ${data.alignment}-byte boundary.`,
    });
    const dirty = bytes.subarray(start, stop).findIndex(byte => byte !== 0);
    if (dirty >= 0) report('NONZERO_PADDING', 'Expected zero-filled alignment padding.', start + dirty, 1, 'warning');
  }

  function gap(start: number, stop: number, trailing: boolean) {
    const aligned = Math.min(align(start), stop);
    padding(start, aligned);
    if (aligned === stop) return;
    const name = trailing ? 'Trailing data' : 'Unreferenced gap';
    const summary = `${stop - aligned} bytes beyond the required alignment are outside tensor extents.`;
    regions.push({
      id: `gap-${aligned}`, name, category: trailing ? 'trailer' : 'padding', colorIndex: 8,
      start: aligned, end: stop - 1, summary,
    });
    report(trailing ? 'TRAILING_DATA' : 'UNREFERENCED_GAP', summary, aligned, stop - aligned, 'warning');
  }

  padding(directoryEnd, Math.min(bytes.length, base));
  let cursor = base;
  const sorted = [...data.tensors].sort((a, b) => a.offset < b.offset ? -1 : a.offset > b.offset ? 1 : 0);
  for (const [i, tensor] of sorted.entries()) {
    if (tensor.offset % BigInt(data.alignment) !== 0n) {
      report('MISALIGNED_TENSOR', `${tensor.name} starts at unaligned relative offset ${tensor.offset}.`, tensor.offsetField, 8);
    }
    const absolute = BigInt(base) + tensor.offset;
    if (absolute >= BigInt(bytes.length)) {
      report('TENSOR_OUT_OF_BOUNDS', `${tensor.name} starts at ${absolute}, outside the file.`, tensor.offsetField, 8);
      continue;
    }

    const start = Number(absolute);
    if (start < cursor) {
      report('OVERLAPPING_TENSORS', `${tensor.name} overlaps a preceding tensor.`, tensor.offsetField, 8);
    } else {
      gap(cursor, start, false);
    }

    // An unknown encoding can occupy the span up to the next tensor. Keep it opaque.
    const nextOffset = sorted[i + 1]?.offset;
    const unknownEnd = nextOffset === undefined ? BigInt(bytes.length) : BigInt(base) + nextOffset;
    const end = tensor.size === undefined ? unknownEnd : absolute + tensor.size;
    if (tensor.size !== undefined && end > BigInt(bytes.length)) {
      report('TRUNCATED_TENSOR', `${tensor.name} requires ${tensor.size} bytes, only ${bytes.length - start} remain.`, tensor.offsetField, 8);
    }
    const stop = end > BigInt(bytes.length) ? bytes.length : Number(end);
    if (stop > start) {
      tensor.payloadId = `${tensor.id}-data`;
      regions.push({
        id: tensor.payloadId, name: `${tensor.name} storage`, start, end: stop - 1, category: 'payload',
        colorIndex: tensor.type === 'Q4_K' ? 4 : tensor.type === 'Q8_0' ? 5 : 7,
        summary: tensor.size === undefined ? 'Undecoded storage extent inferred from file layout.' : `${tensor.type} · ${tensor.size} encoded bytes`,
      });
    }
    cursor = Math.max(cursor, stop);
  }
  if (cursor < bytes.length) gap(cursor, bytes.length, true);
}

function storageTotals(regions: ByteRegion[], tensors: Tensor[]): BloatSlice[] {
  const totals = new Map<string, BloatSlice>();
  const storageLabels = new Map(tensors.map(t => [t.payloadId, `${t.type} storage`]));
  const tableLabels = { metadata: 'Metadata', index: 'Tensor directory' };
  let accounted = 0;
  for (const r of regions) {
    const label = r.category === 'metadata' || r.category === 'index'
      ? tableLabels[r.category]
      : storageLabels.get(r.id) ?? r.name;
    const bytes = Math.max(0, r.end + 1 - Math.max(r.start, accounted));
    accounted = Math.max(accounted, r.end + 1);
    const slice = totals.get(label);
    if (slice) slice.bytes += bytes;
    else if (bytes) totals.set(label, { label, bytes, colorIndex: r.colorIndex, regionId: r.id });
  }
  return [...totals.values()];
}

export function parseGguf(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: GgufData = { littleEndian: true, alignment: 32, metadata: [], tensors: [] };
  const reader = new Reader(bytes);
  const report: Report = (code, message, offset, length, severity = 'error') => {
    const start = Math.min(bytes.length - 1, offset);
    const end = Math.min(bytes.length - 1, offset + length - 1);
    diagnostics.push({ severity, code, message, ...(bytes.length ? { start, end } : {}) });
  };

  try {
    reader.take(4);
    if (!detectGguf(bytes)) throw new ParseIssue('INVALID_MAGIC', 'Expected GGUF magic.', 0, 4);
    const fields = [field('Magic', 'GGUF', 0, 4)];
    regions.push({
      id: 'header', name: 'GGUF header', category: 'header', colorIndex: 1, start: 0,
      end: Math.min(23, bytes.length - 1), summary: 'Format version and table counts.', fields,
    });
    const versionOffset = reader.take(4);
    data.littleEndian = reader.little = reader.view.getUint32(versionOffset, false) !== 3;
    const version = reader.view.getUint32(versionOffset, reader.little);
    data.version = version;
    fields.push(field('Version', version, 4, 4));
    if (version !== 2 && version !== 3) {
      throw new ParseIssue('UNSUPPORTED_VERSION', `Unsupported GGUF version ${version}.`, 4, 4);
    }
    const tensorCount = reader.count();
    fields.push(field('Tensor count', tensorCount, 8, 8));
    const kvCount = reader.count();
    fields.push(field('Metadata count', kvCount, 16, 8));
    // Bound the number of interactive regions even for structurally valid huge tables.
    if (kvCount > 65536 || tensorCount > 65536) {
      const offset = kvCount > 65536 ? 16 : 8;
      throw new ParseIssue('TABLE_LIMIT', 'Table exceeds the inspection limit of 65,536 entries.', offset, 8);
    }
    for (let i = 0; i < kvCount; i++) readMetadata(reader, data, regions, report);
    for (let i = 0; i < tensorCount; i++) readTensor(reader, data, regions, report);
    mapStorage(bytes, reader.pos, data, regions, report);
  } catch (error) {
    if (!(error instanceof ParseIssue)) throw error;
    report(error.code, error.message, error.offset, error.length);
    const start = (regions.at(-1)?.end ?? -1) + 1;
    if (start < bytes.length) {
      regions.push({
        id: 'undecoded', name: 'Undecoded bytes', start, end: bytes.length - 1, colorIndex: 8,
        category: 'trailer', summary: error.message,
      });
    }
  }
  return {
    formatId: 'gguf', formatName: 'GGUF LLM Weights', data, regions, diagnostics,
    bloat: storageTotals(regions, data.tensors),
    summary: `GGUF${data.version === undefined ? '' : ' v' + data.version} · ${data.metadata.length} metadata entries · ${data.tensors.length} tensor descriptors`,
  };
}
