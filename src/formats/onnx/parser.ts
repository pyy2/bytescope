import type { ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';

type Scalar = 'int' | 'text' | 'bytes' | 'dims';
type Message = keyof typeof schema;
type FieldSpec = readonly [string, Scalar | Message];

// Field numbers from https://github.com/onnx/onnx/blob/main/onnx/onnx.proto.
// Only descend into fields declared as messages. In particular,
// raw weights and arbitrary attribute bytes never enter the protobuf reader.
const schema = {
  Model: {
    1: ['ir_version', 'int'], 2: ['producer_name', 'text'], 3: ['producer_version', 'text'],
    4: ['domain', 'text'], 5: ['model_version', 'int'], 7: ['graph', 'Graph'],
    8: ['opset_import', 'Opset'], 20: ['training_info', 'Training'], 25: ['functions', 'Function'],
  },
  Graph: {
    1: ['node', 'Node'], 2: ['name', 'text'], 5: ['initializer', 'Tensor'],
    11: ['input', 'Value'], 12: ['output', 'Value'], 13: ['value_info', 'Value'],
    15: ['sparse_initializer', 'Sparse'],
  },
  Node: {
    1: ['input', 'text'], 2: ['output', 'text'], 3: ['name', 'text'], 4: ['op_type', 'text'],
    5: ['attribute', 'Attribute'], 7: ['domain', 'text'],
  },
  Tensor: {
    1: ['dims', 'dims'], 2: ['data_type', 'int'], 3: ['segment', 'Segment'],
    8: ['name', 'text'], 9: ['raw_data', 'bytes'], 13: ['external_data', 'Entry'],
    14: ['data_location', 'int'],
  },
  Segment: { 1: ['begin', 'int'], 2: ['end', 'int'] },
  Entry: { 1: ['key', 'text'], 2: ['value', 'text'] },
  Opset: { 1: ['domain', 'text'], 2: ['version', 'int'] },
  Value: { 1: ['name', 'text'], 2: ['type', 'Type'] },
  Type: { 1: ['tensor_type', 'TensorType'] },
  TensorType: { 1: ['elem_type', 'int'], 2: ['shape', 'Shape'] },
  Shape: { 1: ['dim', 'Dimension'] },
  Dimension: { 1: ['dim_value', 'int'], 2: ['dim_param', 'text'] },
  Attribute: {
    1: ['name', 'text'], 5: ['t', 'Tensor'], 6: ['g', 'Graph'], 10: ['tensors', 'Tensor'],
    11: ['graphs', 'Graph'], 22: ['sparse_tensor', 'Sparse'], 23: ['sparse_tensors', 'Sparse'],
  },
  Sparse: { 1: ['values', 'Tensor'], 2: ['indices', 'Tensor'], 3: ['dims', 'dims'] },
  Training: { 1: ['initialization', 'Graph'], 2: ['algorithm', 'Graph'] },
  Function: { 1: ['name', 'text'], 7: ['node', 'Node'], 9: ['opset_import', 'Opset'], 11: ['attribute_proto', 'Attribute'] },
} as const;

interface Field extends ByteRegion {
  payload: number;
  value?: string;
  dimensions?: string[];
  children?: Field[];
}

export interface GraphItem {
  region: ByteRegion;
  kind: 'Input' | 'Initializer' | 'Operator' | 'Output';
  label: string;
  detail: string;
  inputs: string[];
  outputs: string[];
}

export interface OnnxData {
  irVersion: string;
  producer: string;
  opsets: string[];
  graphName: string;
  items: GraphItem[];
}

const types = [
  'UNDEFINED', 'FLOAT', 'UINT8', 'INT8', 'UINT16', 'INT16', 'INT32', 'INT64',
  'STRING', 'BOOL', 'FLOAT16', 'DOUBLE', 'UINT32', 'UINT64', 'COMPLEX64', 'COMPLEX128',
  'BFLOAT16', 'FLOAT8E4M3FN', 'FLOAT8E4M3FNUZ', 'FLOAT8E5M2', 'FLOAT8E5M2FNUZ',
  'UINT4', 'INT4', 'FLOAT4E2M1', 'FLOAT8E8M0', 'UINT2', 'INT2', 'FLOAT6E2M3', 'FLOAT6E3M2',
];
const bitsPerElement = [
  0, 32, 8, 8, 16, 16, 32, 64, 0, 8, 16, 64, 32, 64, 64, 128,
  16, 8, 8, 8, 8, 4, 4, 4, 8, 2, 2, 6, 6,
];
const standardDomains = new Set(['', 'ai.onnx', 'ai.onnx.ml', 'ai.onnx.preview.training', 'ai.onnx.training']);
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
const maxFields = 60_000;
const maxDimensions = 1024;
const safeBytes = BigInt(Number.MAX_SAFE_INTEGER);

function varint(bytes: Uint8Array, start: number, stop: number) {
  let value = 0n;
  for (let i = start; i < stop && i < start + 10; i++) {
    const octet = bytes[i];
    if (i === start + 9 && octet > 1) return;
    value |= BigInt(octet & 127) << BigInt(7 * (i - start));
    if (octet < 128) return { value, next: i + 1 };
  }
}

function last(fields: Field[] | undefined, name: string): Field | undefined {
  if (!fields) return;
  for (let i = fields.length - 1; i >= 0; i--) {
    if (fields[i].name === name) return fields[i];
  }
}

function value(fields: Field[] | undefined, name: string) {
  return last(fields, name)?.value ?? '';
}

function unsafeLocation(bytes: Uint8Array, start: number, end: number) {
  const separator = (n: number) => n === 47 || n === 92;
  if (start > end) return false;
  if (separator(bytes[start])) return true;
  const letter = bytes[start] | 32;
  if (letter >= 97 && letter <= 122 && start + 2 <= end &&
      bytes[start + 1] === 58 && separator(bytes[start + 2])) return true;

  // Check components in the original bytes, including beyond the display limit.
  let component = start;
  for (let i = start; i <= end + 1; i++) {
    if (i <= end && !separator(bytes[i])) continue;
    if (i - component === 2 && bytes[component] === 46 && bytes[component + 1] === 46) return true;
    component = i + 1;
  }
  return false;
}

class Dissector {
  diagnostics: FormatDiagnostic[] = [];
  framed = true;
  private count = 0;
  private packedDimensionsLeft = maxFields;
  private textBudget = 4 * 1024 * 1024;

  constructor(private bytes: Uint8Array) {}

  issue(code: string, message: string, start: number, end: number, severity: FormatDiagnostic['severity'] = 'error') {
    if (this.diagnostics.length >= 256) {
      if (this.diagnostics.length === 256) {
        this.diagnostics.push({ severity: 'warning', code: 'FINDING_LIMIT', message: 'Further findings omitted.', start, end });
      }
      return;
    }
    const range = this.bytes.length ? { start, end } : {};
    this.diagnostics.push({ severity, code, message, ...range });
  }

  private invalid(code: string, message: string, start: number, end: number) {
    this.framed = false;
    this.issue(code, message, start, end);
  }

  read(kind: Message, start: number, stop: number, depth = 0): Field[] {
    const result: Field[] = [];
    const definitions: Record<number, FieldSpec> = schema[kind];
    let pos = start;
    while (pos < stop) {
      if (this.count >= maxFields || depth > 48) {
        this.invalid('INSPECTION_LIMIT', 'Inspection stopped at the field or nesting limit.', pos, stop - 1);
        break;
      }
      this.count++;
      const tagStart = pos;
      const tag = varint(this.bytes, pos, stop);
      if (!tag || tag.value < 8n || tag.value > 0xffffffffn) {
        this.invalid('INVALID_TAG', 'Invalid or incomplete protobuf field tag.', pos,
          (tag?.next ?? Math.min(stop, pos + 10)) - 1);
        break;
      }
      pos = tag.next;
      const number = Number(tag.value >> 3n);
      const wire = Number(tag.value & 7n);
      const [name, type] = definitions[number] ?? [`field ${number}`, undefined];
      let payload = pos;
      let scalar: bigint | undefined;
      let length = 0n;
      if (wire === 0 || wire === 2) {
        const n = varint(this.bytes, pos, stop);
        if (!n) {
          const rawLength = wire === 2 && name === 'raw_data';
          const overflow = stop - pos >= 10;
          const rawCode = overflow ? 'RAW_DATA_OVERFLOW' : 'RAW_DATA_TRUNCATED';
          this.invalid(rawLength ? rawCode : 'INVALID_VARINT',
            `${overflow ? 'Overflowing' : 'Incomplete'} varint for ${kind}.${name}.`, tagStart, Math.min(stop, pos + 10) - 1);
          break;
        }
        pos = n.next;
        if (wire === 0) scalar = BigInt.asIntN(64, n.value);
        else {
          payload = pos;
          length = n.value;
        }
      } else if (wire === 1 || wire === 5) {
        length = wire === 1 ? 8n : 4n;
      } else {
        this.invalid('INVALID_WIRE', `Unsupported wire type ${wire} in ${kind}.`, tagStart, pos - 1);
        break;
      }
      const truncated = length > BigInt(stop - pos);
      pos = truncated ? stop : pos + Number(length);
      if (truncated) {
        const rawCode = length > 0x7fffffffn ? 'RAW_DATA_OVERFLOW' : 'RAW_DATA_TRUNCATED';
        this.invalid(name === 'raw_data' ? rawCode : 'TRUNCATED_FIELD',
          `${kind}.${name} declares ${length} bytes, with only ${stop - payload} available.`, tagStart, pos - 1);
      }
      const field: Field = {
        id: `onnx-${tagStart}`, name, start: tagStart, end: pos - 1, payload,
        category: 'metadata', colorIndex: 2, summary: `${kind} field ${number} · wire type ${wire}`,
      };
      result.push(field);
      if (!type) continue;
      const validWire = type === 'dims' ? wire === 0 || wire === 2 : wire === (type === 'int' ? 0 : 2);
      if (!validWire) {
        this.invalid('WRONG_WIRE_TYPE', `Unexpected wire type for ${kind}.${name}.`, tagStart, tag.next - 1);
        continue;
      }
      if (type === 'dims') {
        field.dimensions = scalar === undefined ? this.packedDims(payload, pos) : [String(scalar)];
        field.value = field.dimensions.join(' × ');
      } else if (type === 'int') {
        field.value = String(scalar);
      } else if (type === 'text') {
        const size = pos - payload;
        const display = Math.min(size, this.textBudget, 4096);
        this.textBudget -= display;
        if (display < size) {
          this.issue('TEXT_LIMIT', `${name} exceeds the text inspection limit.`, tagStart, pos - 1, 'warning');
        }
        try {
          // A clipped preview may end halfway through a UTF-8 code point.
          const utf8 = display < size ? new TextDecoder() : decoder;
          field.value = utf8.decode(this.bytes.subarray(payload, payload + display));
          if (display < size) field.value += '…';
        } catch {
          this.invalid('INVALID_TEXT', `Could not decode ${kind}.${name} as UTF-8.`, tagStart, pos - 1);
        }
      } else if (type === 'bytes') {
        field.category = 'payload';
        field.colorIndex = 5;
        field.value = `${pos - payload} bytes`;
      } else {
        field.children = this.read(type, payload, pos, depth + 1);
        this.inspect(type, field);
      }
      if (field.value !== undefined) {
        field.summary = field.value;
        field.fields = [{ key: name, value: field.value, offset: payload < pos ? payload : tagStart, length: pos - payload }];
      }
    }
    return result;
  }

  private packedDims(start: number, stop: number): string[] {
    const dims: string[] = [];
    let pos = start;
    while (pos < stop) {
      const dim = varint(this.bytes, pos, stop);
      if (!dim || dims.length === maxDimensions || this.packedDimensionsLeft === 0) {
        this.invalid('INVALID_DIMENSIONS', 'Incomplete or oversized packed tensor shape.', pos, stop - 1);
        break;
      }
      this.packedDimensionsLeft--;
      dims.push(String(BigInt.asIntN(64, dim.value)));
      pos = dim.next;
    }
    return dims;
  }

  private inspect(type: Message, field: Field) {
    const children = field.children ?? [];
    if (type === 'Tensor') this.inspectTensor(children);
    if (type === 'Entry' && value(children, 'key') === 'location') {
      const path = last(children, 'value');
      if (path && unsafeLocation(this.bytes, path.payload, path.end)) {
        this.issue('EXTERNAL_DATA_PATH_TRAVERSAL',
          'External tensor location contains a parent or absolute path (CVE-2022-25882 / CVE-2024-27318).',
          path.payload, path.end);
      }
    }
    if (type === 'Node' || type === 'Opset') {
      const domain = last(children, 'domain');
      if (domain?.value && !standardDomains.has(domain.value)) {
        this.issue('CUSTOM_OP_DOMAIN', `Non-standard operator domain “${domain.value}”.`,
          domain.payload, domain.end, 'warning');
      }
    }
    field.summary = value(children, 'op_type') || value(children, 'name') || `${type} · ${children.length} fields`;
  }

  private inspectTensor(fields: Field[]) {
    const raw = last(fields, 'raw_data');
    if (!raw) return;
    const width = bitsPerElement[Number(value(fields, 'data_type'))];
    if (!width) return;
    let elements = 1n;
    for (const field of fields) {
      for (const dimension of field.dimensions ?? []) {
        const dim = BigInt(dimension);
        if (dim < 0n) {
          this.issue('INVALID_DIMENSIONS', 'Tensor dimensions must be nonnegative.', field.start, field.end);
          return;
        }
        // Saturate even for long adversarial shapes. A later zero still wins.
        elements *= dim;
        if (elements > safeBytes * 8n) elements = safeBytes * 8n + 1n;
      }
    }
    const segment = last(fields, 'segment');
    if (segment) {
      const begin = BigInt(value(segment.children, 'begin') || 0);
      const end = BigInt(value(segment.children, 'end') || 0);
      if (begin < 0n || begin > end || end > elements) {
        this.issue('INVALID_SEGMENT', 'Segment falls outside the tensor shape.', segment.start, segment.end);
        return;
      }
      elements = end - begin;
    }
    const expected = (elements * BigInt(width) + 7n) / 8n;
    const actual = BigInt(raw.end + 1 - raw.payload);
    if (expected > safeBytes) {
      this.issue('RAW_DATA_OVERFLOW', 'Tensor shape exceeds the safe byte addressing range.', raw.start, raw.end);
    } else if (actual !== expected) {
      this.issue(actual < expected ? 'RAW_DATA_TRUNCATED' : 'RAW_DATA_OVERFLOW',
        `Tensor shape requires ${expected} bytes, raw_data contains ${actual}.`, raw.start, raw.end);
    }
  }
}

function graphItems(graph?: Field): GraphItem[] {
  const items: GraphItem[] = [];
  for (const region of graph?.children ?? []) {
    const fields = region.children ?? [];
    const name = value(fields, 'name');
    if (region.name === 'node') {
      region.category = 'code';
      region.colorIndex = 3;
      const ports = (key: string) => fields.filter(f => f.name === key && f.value).map(f => f.value!);
      items.push({
        region, kind: 'Operator', label: value(fields, 'op_type') || '(missing op_type)',
        detail: [value(fields, 'domain'), name].filter(Boolean).join(' · '),
        inputs: ports('input'), outputs: ports('output'),
      });
    } else if (['input', 'output', 'initializer', 'sparse_initializer'].includes(region.name)) {
      const input = region.name === 'input';
      const output = region.name === 'output';
      const sparse = region.name === 'sparse_initializer';
      const tensor = sparse ? last(fields, 'values')?.children : fields;
      const label = sparse ? value(tensor, 'name') : name;
      region.colorIndex = input ? 1 : output ? 6 : 5;
      const tensorType = last(last(fields, 'type')?.children, 'tensor_type');
      const typeId = value(tensor, 'data_type') || value(tensorType?.children, 'elem_type');
      const type = types[Number(typeId)] || 'Unknown type';
      const shape = last(tensorType?.children, 'shape');
      const dims = input || output
        ? shape?.children?.map(d => value(d.children, 'dim_value') || value(d.children, 'dim_param') || '?')
        : fields.flatMap(f => f.dimensions ?? []);
      const detail = [typeId && type, dims && `[${dims.join(' × ')}]`].filter(Boolean).join(' ');
      items.push({
        region, kind: input ? 'Input' : output ? 'Output' : 'Initializer',
        label, detail, inputs: output && label ? [label] : [], outputs: !output && label ? [label] : [],
      });
    }
  }
  return items;
}

function dissect(bytes: Uint8Array) {
  const reader = new Dissector(bytes);
  const regions = reader.read('Model', 0, bytes.length);
  const graph = last(regions, 'graph');
  const irVersion = value(regions, 'ir_version');
  const imports = regions.filter(f => f.name === 'opset_import');
  const validIr = BigInt(irVersion || 0) > 0n;
  const validImports = imports.length > 0 && imports.every(f => BigInt(value(f.children, 'version') || 0) > 0n);
  const graphName = value(graph?.children, 'name');
  const items = graphItems(graph);
  const graphEvidence = graphName || items.some(item => item.label && item.label !== '(missing op_type)');
  const identifiable = Boolean(reader.framed && validIr && validImports && graphEvidence);
  const missing = (label: string, field?: Field) => reader.issue('INVALID_MODEL', `Missing or invalid ${label}.`,
    field?.start ?? 0, field?.end ?? Math.max(0, bytes.length - 1));
  if (!validIr) missing('ir_version', last(regions, 'ir_version'));
  if (!validImports && (!validIr || BigInt(irVersion) >= 3n || imports.length)) missing('opset_import', imports[0]);
  if (!graphEvidence) missing('graph', graph);

  const data: OnnxData = {
    irVersion, producer: value(regions, 'producer_name'), graphName, items,
    opsets: imports.map(f => `${value(f.children, 'domain') || 'ai.onnx'} v${value(f.children, 'version') || '?'}`),
  };
  const ir = last(regions, 'ir_version');
  if (ir) {
    ir.colorIndex = 1;
    ir.category = 'header';
  }
  const parsed: ParsedFile = {
    formatId: 'onnx', formatName: 'ONNX Model',
    summary: `${graphName || 'Unnamed graph'} · IR ${irVersion || '?'} · ${items.filter(i => i.kind === 'Operator').length} operators`,
    data, regions, diagnostics: reader.diagnostics,
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  };
  return { parsed, identifiable };
}

const foreignHeaders = [
  [0x89, 0x50, 0x4e, 0x47], [0x00, 0x61, 0x73, 0x6d], [0x25, 0x50, 0x44, 0x46],
  [0x7f, 0x45, 0x4c, 0x46], Array.from('SQLite format 3\0', c => c.charCodeAt(0)),
  [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8],
];

export function detectOnnx(bytes: Uint8Array, fileName?: string): boolean {
  if (foreignHeaders.some(header => header.every((octet, i) => bytes[i] === octet))) return false;
  if (fileName && /\.onnx$/i.test(fileName)) return true;
  if (bytes.length < 8) return false;
  return dissect(bytes).identifiable;
}

export function parseOnnx(bytes: Uint8Array): ParsedFile {
  return dissect(bytes).parsed;
}
