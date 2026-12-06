import type { BloatSlice, ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

const valueTypes = [
  'UINT8', 'INT8', 'UINT16', 'INT16', 'UINT32', 'INT32', 'FLOAT32',
  'BOOL', 'STRING', 'ARRAY', 'UINT64', 'INT64', 'FLOAT64',
];
const widths = [1, 1, 2, 2, 4, 4, 4, 1, 0, 0, 8, 8, 8];
const decoder = new TextDecoder();

// GGML storage is measured in complete blocks along the first (contiguous) dimension.
const encodings: Record<number, [name: string, elements: number, bytes: number]> = {
  0: ['F32', 1, 4],
  1: ['F16', 1, 2],
  2: ['Q4_0', 32, 18],
  3: ['Q4_1', 32, 20],
  6: ['Q5_0', 32, 22],
  7: ['Q5_1', 32, 24],
  8: ['Q8_0', 32, 34],
  9: ['Q8_1', 32, 36],
  10: ['Q2_K', 256, 84],
  11: ['Q3_K', 256, 110],
  12: ['Q4_K', 256, 144],
  13: ['Q5_K', 256, 176],
  14: ['Q6_K', 256, 210],
  15: ['Q8_K', 256, 292],
  24: ['I8', 1, 1],
  25: ['I16', 1, 2],
  26: ['I32', 1, 4],
  27: ['I64', 1, 8],
  28: ['F64', 1, 8],
  30: ['BF16', 1, 2],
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
    if (type >= valueTypes.length) {
      throw new ParseIssue('UNKNOWN_KV_TYPE', `Unknown metadata type ${type}. Its width is unspecified.`, this.pos - 4, 4);
    }
    return type;
  }

  value(type: number, depth = 0, preview = true): string {
    if (type === 8) return this.string(preview ? 160 : 0);
    if (type === 9) {
      if (depth >= 8) {
        throw new ParseIssue('ARRAY_DEPTH_LIMIT', 'Array nesting exceeds the inspection limit of eight levels.', this.pos - 4, 4);
      }
      const itemType = this.type();
      const count = this.count();
      // Numeric arrays can be skipped in one step. Strings and nested arrays
      // each carry their own length, so limit the work spent walking them.
      if (!widths[itemType]) {
        if (count > this.variableItemsLeft) {
          throw new ParseIssue('ARRAY_ITEM_LIMIT', 'Variable-length arrays exceed the inspection budget of two million items.', this.pos - 8, 8);
        }
        this.variableItemsLeft -= count;
      }
      const shown = preview ? Math.min(count, 4) : 0;
      const items: string[] = [];
      for (let i = 0; i < shown; i++) items.push(this.value(itemType, depth + 1));
      if (widths[itemType]) {
        const start = this.take((count - shown) * widths[itemType]);
        if (itemType === 7) {
          const bad = this.bytes.subarray(start, this.pos).findIndex(byte => byte > 1);
          if (bad >= 0) throw new ParseIssue('INVALID_BOOL', 'Expected a boolean byte of zero or one.', start + bad);
        }
      } else {
        for (let i = shown; i < count; i++) this.value(itemType, depth + 1, false);
      }
      if (!preview) return '';
      if (shown < count) items.push('…');
      const shape = `${valueTypes[itemType]}[${count}]`;
      return items.length ? `${shape} · ${items.join(', ')}` : shape;
    }

    const start = this.take(widths[type]);
    const v = this.view;
    switch (type) {
      case 0: return String(v.getUint8(start));
      case 1: return String(v.getInt8(start));
      case 2: return String(v.getUint16(start, this.little));
      case 3: return String(v.getInt16(start, this.little));
      case 4: return String(v.getUint32(start, this.little));
      case 5: return String(v.getInt32(start, this.little));
      case 6: return String(v.getFloat32(start, this.little));
      case 7: {
        const flag = v.getUint8(start);
        if (flag > 1) throw new ParseIssue('INVALID_BOOL', `Invalid boolean byte ${flag}.`, start);
        return String(flag === 1);
      }
      case 10: return String(v.getBigUint64(start, this.little));
      case 11: return String(v.getBigInt64(start, this.little));
      default: return String(v.getFloat64(start, this.little));
    }
  }
}

function field(key: string, value: string | number | bigint, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

type Report = (code: string, message: string, start: number, length: number, severity?: FormatDiagnostic['severity']) => void;

function readMetadata(reader: Reader, data: GgufData, regions: ByteRegion[]) {
  const start = reader.pos;
  const key = reader.string(512);
  const typeStart = reader.pos;
  const type = reader.type();
  const valueStart = reader.pos;
  const value = reader.value(type);
  const entry = { id: `kv-${data.metadata.length}`, key, type: valueTypes[type], value };
  data.metadata.push(entry);
  regions.push({
    id: entry.id, name: key, category: 'metadata', colorIndex: 2, start, end: reader.pos - 1,
    summary: `${entry.type} · ${value}`,
    fields: [
      field('Key', key, start, typeStart - start),
      field('Value type', entry.type, typeStart, 4),
      field('Value', value, valueStart, reader.pos - valueStart),
    ],
  });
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
  const dimensions = Array.from({ length: rank }, () => reader.u64());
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
    const elements = dimensions.reduce((a, b) => a * b, 1n);
    tensor.size = elements / BigInt(encoding[1]) * BigInt(encoding[2]);
  }

  const shape = dimensions.join(' × ');
  regions.push({
    id, name, start, end: reader.pos - 1, category: 'index', colorIndex: 3,
    summary: `${type} · ${shape} · offset +${offset} from tensor data`,
    fields: [
      field('Tensor name', name, start, rankStart - start),
      field('Rank', rank, rankStart, 4),
      field('Dimensions', shape, rankStart + 4, rank * 8),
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
    let version = reader.u32();
    if (reader.view.getUint32(4, false) === 3) {
      data.littleEndian = reader.little = false;
      version = 3;
    }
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
    for (let i = 0; i < kvCount; i++) readMetadata(reader, data, regions);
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
