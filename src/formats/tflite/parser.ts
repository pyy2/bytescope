import type { ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export interface Tensor {
  id: string;
  index: number;
  name: string;
  type: string;
  shape: number[];
  buffer: number;
}

export interface Operator {
  id: string;
  index: number;
  opcode: number;
  name: string;
  inputs: number[];
  outputs: number[];
}

export interface Subgraph {
  id: string;
  index: number;
  name: string;
  inputs: number[];
  outputs: number[];
  tensors: Tensor[];
  operators: Operator[];
}

export interface ModelData {
  version?: number;
  codes: { index: number; name: string; builtin: number; version: number }[];
  graphs: Subgraph[];
  bufferCount: number;
}

const slots = {
  Model: ['version', 'operator_codes', 'subgraphs', 'description', 'buffers', 'metadata_buffer',
    'metadata', 'signature_defs', 'external_buffer_groups', 'external_buffers'],
  OperatorCode: ['deprecated_builtin_code', 'custom_code', 'version', 'builtin_code'],
  SubGraph: ['tensors', 'inputs', 'outputs', 'operators', 'name', 'debug_metadata_index'],
  Tensor: ['shape', 'type', 'buffer', 'name', 'quantization', 'is_variable', 'sparsity',
    'shape_signature', 'has_rank', 'variant_tensors', 'external_buffer'],
  Operator: ['opcode_index', 'inputs', 'outputs', 'builtin_options_type', 'builtin_options', 'custom_options',
    'custom_options_format', 'mutating_variable_inputs', 'intermediates', 'large_custom_options_offset',
    'large_custom_options_size', 'builtin_options_2_type', 'builtin_options_2', 'debug_metadata_index'],
  Buffer: ['data', 'offset', 'size'],
};

type Kind = keyof typeof slots;
interface Table {
  kind: Kind;
  body: ByteRegion;
  vt: number;
  vtSize: number;
}
interface Vector {
  start: number;
  count: number;
}

const colors: Record<Kind, ColorIndex> = {
  Model: 1, OperatorCode: 3, SubGraph: 4, Tensor: 5, Operator: 6, Buffer: 7,
};

const tensorTypes = [
  'FLOAT32', 'FLOAT16', 'INT32', 'UINT8', 'INT64', 'STRING', 'BOOL', 'INT16',
  'COMPLEX64', 'INT8', 'FLOAT64', 'COMPLEX128', 'UINT64', 'RESOURCE', 'VARIANT',
  'UINT32', 'UINT16', 'INT4', 'BFLOAT16', 'INT2', 'UINT4', 'FLOAT8_E4M3FN', 'FLOAT8_E5M2',
];
// BuiltinOperator identifiers from TensorFlow Lite schema.fbs.
const builtinNames: Record<number, string> = {
  0: 'ADD', 1: 'AVERAGE_POOL_2D', 2: 'CONCATENATION', 3: 'CONV_2D', 4: 'DEPTHWISE_CONV_2D',
  5: 'DEPTH_TO_SPACE', 6: 'DEQUANTIZE', 7: 'EMBEDDING_LOOKUP', 8: 'FLOOR', 9: 'FULLY_CONNECTED',
  10: 'HASHTABLE_LOOKUP', 11: 'L2_NORMALIZATION', 12: 'L2_POOL_2D',
  13: 'LOCAL_RESPONSE_NORMALIZATION', 14: 'LOGISTIC', 15: 'LSH_PROJECTION', 16: 'LSTM',
  17: 'MAX_POOL_2D', 18: 'MUL', 19: 'RELU', 20: 'RELU_N1_TO_1', 21: 'RELU6', 22: 'RESHAPE',
  23: 'RESIZE_BILINEAR', 24: 'RNN', 25: 'SOFTMAX', 26: 'SPACE_TO_DEPTH', 27: 'SVDF', 28: 'TANH',
  29: 'CONCAT_EMBEDDINGS', 30: 'SKIP_GRAM', 31: 'CALL', 32: 'CUSTOM',
  33: 'EMBEDDING_LOOKUP_SPARSE', 34: 'PAD', 35: 'UNIDIRECTIONAL_SEQUENCE_RNN', 36: 'GATHER',
  37: 'BATCH_TO_SPACE_ND', 38: 'SPACE_TO_BATCH_ND', 39: 'TRANSPOSE', 40: 'MEAN', 41: 'SUB',
  42: 'DIV', 43: 'SQUEEZE', 44: 'UNIDIRECTIONAL_SEQUENCE_LSTM', 45: 'STRIDED_SLICE',
  46: 'BIDIRECTIONAL_SEQUENCE_RNN', 47: 'EXP', 48: 'TOPK_V2', 49: 'SPLIT', 50: 'LOG_SOFTMAX',
  51: 'DELEGATE', 52: 'BIDIRECTIONAL_SEQUENCE_LSTM', 53: 'CAST', 54: 'PRELU', 55: 'MAXIMUM',
  56: 'ARG_MAX', 57: 'MINIMUM', 58: 'LESS', 59: 'NEG', 60: 'PADV2', 61: 'GREATER',
  62: 'GREATER_EQUAL', 63: 'LESS_EQUAL', 64: 'SELECT', 65: 'SLICE', 66: 'SIN',
  67: 'TRANSPOSE_CONV', 68: 'SPARSE_TO_DENSE', 69: 'TILE', 70: 'EXPAND_DIMS', 71: 'EQUAL',
  72: 'NOT_EQUAL', 73: 'LOG', 74: 'SUM', 75: 'SQRT', 76: 'RSQRT', 77: 'SHAPE', 78: 'POW',
  79: 'ARG_MIN', 80: 'FAKE_QUANT', 81: 'REDUCE_PROD', 82: 'REDUCE_MAX', 83: 'PACK',
  84: 'LOGICAL_OR', 85: 'ONE_HOT', 86: 'LOGICAL_AND', 87: 'LOGICAL_NOT', 88: 'UNPACK',
  89: 'REDUCE_MIN', 90: 'FLOOR_DIV', 91: 'REDUCE_ANY', 92: 'SQUARE', 93: 'ZEROS_LIKE',
  94: 'FILL', 95: 'FLOOR_MOD', 96: 'RANGE', 97: 'RESIZE_NEAREST_NEIGHBOR', 98: 'LEAKY_RELU',
  99: 'SQUARED_DIFFERENCE', 100: 'MIRROR_PAD', 101: 'ABS', 102: 'SPLIT_V', 103: 'UNIQUE',
  104: 'CEIL', 105: 'REVERSE_V2', 106: 'ADD_N', 107: 'GATHER_ND', 108: 'COS', 109: 'WHERE',
  110: 'RANK', 111: 'ELU', 112: 'REVERSE_SEQUENCE', 113: 'MATRIX_DIAG', 114: 'QUANTIZE',
  115: 'MATRIX_SET_DIAG', 116: 'ROUND', 117: 'HARD_SWISH', 118: 'IF', 119: 'WHILE',
  120: 'NON_MAX_SUPPRESSION_V4', 121: 'NON_MAX_SUPPRESSION_V5', 122: 'SCATTER_ND',
  123: 'SELECT_V2', 124: 'DENSIFY', 125: 'SEGMENT_SUM', 126: 'BATCH_MATMUL',
  127: 'PLACEHOLDER_FOR_GREATER_OP_CODES', 128: 'CUMSUM', 129: 'CALL_ONCE', 130: 'BROADCAST_TO',
  131: 'RFFT2D', 132: 'CONV_3D', 133: 'IMAG', 134: 'REAL', 135: 'COMPLEX_ABS', 136: 'HASHTABLE',
  137: 'HASHTABLE_FIND', 138: 'HASHTABLE_IMPORT', 139: 'HASHTABLE_SIZE', 140: 'REDUCE_ALL',
  141: 'CONV_3D_TRANSPOSE', 142: 'VAR_HANDLE', 143: 'READ_VARIABLE', 144: 'ASSIGN_VARIABLE',
  145: 'BROADCAST_ARGS', 146: 'RANDOM_STANDARD_NORMAL', 147: 'BUCKETIZE', 148: 'RANDOM_UNIFORM',
  149: 'MULTINOMIAL', 150: 'GELU', 151: 'DYNAMIC_UPDATE_SLICE', 152: 'RELU_0_TO_1',
  153: 'UNSORTED_SEGMENT_PROD', 154: 'UNSORTED_SEGMENT_MAX', 155: 'UNSORTED_SEGMENT_SUM',
  156: 'ATAN2', 157: 'UNSORTED_SEGMENT_MIN', 158: 'SIGN', 159: 'BITCAST', 160: 'BITWISE_XOR',
  161: 'RIGHT_SHIFT', 162: 'STABLEHLO_LOGISTIC', 163: 'STABLEHLO_ADD', 164: 'STABLEHLO_DIVIDE',
  165: 'STABLEHLO_MULTIPLY', 166: 'STABLEHLO_MAXIMUM', 167: 'STABLEHLO_RESHAPE',
  168: 'STABLEHLO_CLAMP', 169: 'STABLEHLO_CONCATENATE', 170: 'STABLEHLO_BROADCAST_IN_DIM',
  171: 'STABLEHLO_CONVOLUTION', 172: 'STABLEHLO_SLICE', 173: 'STABLEHLO_CUSTOM_CALL',
  174: 'STABLEHLO_REDUCE', 175: 'STABLEHLO_ABS', 176: 'STABLEHLO_AND', 177: 'STABLEHLO_COSINE',
  178: 'STABLEHLO_EXPONENTIAL', 179: 'STABLEHLO_FLOOR', 180: 'STABLEHLO_LOG',
  181: 'STABLEHLO_MINIMUM', 182: 'STABLEHLO_NEGATE', 183: 'STABLEHLO_OR', 184: 'STABLEHLO_POWER',
  185: 'STABLEHLO_REMAINDER', 186: 'STABLEHLO_RSQRT', 187: 'STABLEHLO_SELECT',
  188: 'STABLEHLO_SUBTRACT', 189: 'STABLEHLO_TANH', 190: 'STABLEHLO_SCATTER',
  191: 'STABLEHLO_COMPARE', 192: 'STABLEHLO_CONVERT', 193: 'STABLEHLO_DYNAMIC_SLICE',
  194: 'STABLEHLO_DYNAMIC_UPDATE_SLICE', 195: 'STABLEHLO_PAD', 196: 'STABLEHLO_IOTA',
  197: 'STABLEHLO_DOT_GENERAL', 198: 'STABLEHLO_REDUCE_WINDOW', 199: 'STABLEHLO_SORT',
  200: 'STABLEHLO_WHILE', 201: 'STABLEHLO_GATHER', 202: 'STABLEHLO_TRANSPOSE', 203: 'DILATE',
  204: 'STABLEHLO_RNG_BIT_GENERATOR', 205: 'REDUCE_WINDOW', 206: 'STABLEHLO_COMPOSITE',
  207: 'STABLEHLO_SHIFT_LEFT', 208: 'STABLEHLO_CBRT', 209: 'STABLEHLO_CASE',
};

const decoder = new TextDecoder();
const maxUint64 = (1n << 64n) - 1n;

export function detectTflite(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes.length >= 8 && bytes[4] === 0x54 && bytes[5] === 0x46
    && bytes[6] === 0x4c && bytes[7] === 0x33;
}

class ModelReader {
  private readonly view: DataView;
  private readonly regions: ByteRegion[] = [];
  private readonly diagnostics: FormatDiagnostic[] = [];
  private readonly data: ModelData = { codes: [], graphs: [], bufferCount: 0 };
  private readonly codeNames = new Map<number, string>();
  private codeCount = 0;
  // Bound expansion even if many references alias the same table or vector.
  private tablesLeft = 8192;
  private elementsLeft = 65536;
  private limited = false;
  private reportedForwardVtable = false;

  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  private report(code: string, message: string, start: number, width: number,
                 severity: FormatDiagnostic['severity'] = 'error') {
    if (this.diagnostics.length >= 256) {
      if (this.diagnostics.length === 256) {
        this.diagnostics.push({ code: 'DIAGNOSTIC_LIMIT', severity: 'warning', message: 'Further diagnostics omitted.' });
      }
      return;
    }
    const range = this.bytes.length ? { start, end: Math.min(start + width, this.bytes.length) - 1 } : {};
    this.diagnostics.push({ code, message, severity, ...range });
  }

  private limit(at: number) {
    if (!this.limited) {
      this.report('INSPECTION_LIMIT', 'Inspection budget reached. Some model entries were skipped.', at, 4, 'warning');
      this.limited = true;
    }
  }

  private region(id: string, name: string, start: number, length: number, colorIndex: ColorIndex,
                 category: ByteRegion['category'], summary: string, fields: DecodedField[] = []) {
    const region: ByteRegion = { id, name, start, end: start + length - 1, colorIndex, category, summary, fields };
    this.regions.push(region);
    return region;
  }

  private u32(at: number) { return this.view.getUint32(at, true); }
  private u16(at: number) { return this.view.getUint16(at, true); }

  private target(ref: number, label: string): number | undefined {
    const delta = this.u32(ref);
    const at = ref + delta;
    if (delta < 4 || at < 8 || at % 4 !== 0 || at > this.bytes.length - 4) {
      this.report('INVALID_UOFFSET', `${label} points to ${hexOffset(at)}, outside the aligned object area.`, ref, 4);
      return;
    }
    return at;
  }

  private table(ref: number, kind: Kind, id: string, name: string): Table | undefined {
    if (this.tablesLeft <= 0) {
      this.limit(ref);
      return;
    }
    this.tablesLeft--;
    const at = this.target(ref, name);
    if (at === undefined) return;
    const delta = this.view.getInt32(at, true);
    const vt = at - delta;
    if (delta === 0 || vt < 8 || vt % 2 !== 0 || vt > this.bytes.length - 4) {
      this.region(id, name, at, 4, colors[kind], 'index', 'Unreadable vtable pointer',
        [{ key: 'soffset32', value: String(delta), offset: at, length: 4 }]);
      this.report('INVALID_VTABLE_POINTER', `${name} has invalid soffset32 ${delta} (vtable target ${vt}).`, at, 4);
      return;
    }
    const vtSize = this.u16(vt);
    const size = this.u16(vt + 2);
    if (vtSize < 4 || vtSize % 2 || vt + vtSize > this.bytes.length) {
      this.report('INVALID_VTABLE_SIZE', `${name} declares an invalid ${vtSize}-byte vtable.`, vt, 2);
      return;
    }
    if (size < 4 || at + size > this.bytes.length) {
      this.report('INVALID_OBJECT_SIZE', `${name} declares an invalid ${size}-byte table.`, vt + 2, 2);
      return;
    }
    if (vt < at + size && at < vt + vtSize) {
      this.report('VTABLE_OVERLAP', `${name} overlaps its own vtable.`, at, 4);
      return;
    }
    // A serializer may deduplicate thousands of vtables in a healthy model.
    // Keep the first example in the scan and the signed value on every table.
    if (delta < 0 && !this.reportedForwardVtable) {
      this.reportedForwardVtable = true;
      this.report('FORWARD_VTABLE', `${name} uses a negative soffset32 (${delta}) to reach a forward vtable.`, at, 4, 'info');
    }

    const body = this.region(id, name, at, size, colors[kind], kind === 'Operator' ? 'code' : 'metadata',
      `${kind} table · vtable at ${hexOffset(vt)}`,
      [{ key: 'soffset32', value: String(delta), offset: at, length: 4 }]);
    const fields: DecodedField[] = [
      { key: 'Vtable size', value: String(vtSize), offset: vt, length: 2 },
      { key: 'Object size', value: String(size), offset: vt + 2, length: 2 },
    ];
    for (const [i, key] of slots[kind].entries()) {
      const entry = vt + 4 + i * 2;
      if (entry + 2 > vt + vtSize) break;
      const offset = this.u16(entry);
      fields.push({ key, value: offset ? `+${offset}` : 'omitted', offset: entry, length: 2 });
    }
    this.region(id + '/vtable', name + ' vtable', vt, vtSize, 2, 'index',
      `${(vtSize - 4) / 2} slot offsets relative to ${hexOffset(at)}`, fields);
    return { kind, body, vt, vtSize };
  }

  private field(t: Table, slot: number, width: number): number | undefined {
    const entry = t.vt + 4 + slot * 2;
    if (entry + 2 > t.vt + t.vtSize) return;
    const offset = this.u16(entry);
    if (!offset) return;
    const at = t.body.start + offset;
    if (offset < 4 || at % width !== 0 || at + width - 1 > t.body.end) {
      this.report('INVALID_FIELD_OFFSET', `${t.body.name} slot ${slot} cannot hold an aligned ${width}-byte field.`, entry, 2);
      return;
    }
    return at;
  }

  private annotate(t: Table, slot: number, value: string, at: number, length: number) {
    t.body.fields!.push({ key: slots[t.kind][slot], value, offset: at, length });
  }

  private scalar(t: Table, slot: number, kind: 'u32' | 'i32' | 'i8', fallback = 0) {
    const width = kind === 'i8' ? 1 : 4;
    const at = this.field(t, slot, width);
    if (at === undefined) return fallback;
    let value: number;
    if (kind === 'i8') value = this.view.getInt8(at);
    else if (kind === 'i32') value = this.view.getInt32(at, true);
    else value = this.u32(at);
    this.annotate(t, slot, String(value), at, width);
    return value;
  }

  private vector(t: Table, slot: number, stride: number, string = false): Vector | undefined {
    const ref = this.field(t, slot, 4);
    if (ref === undefined) return;
    const name = slots[t.kind][slot];
    const at = this.target(ref, name);
    if (at === undefined) return;
    const count = this.u32(at);
    const end = at + 4 + count * stride;
    const region = this.region(t.body.id + '/' + name, t.body.name + ' · ' + name, at,
      Math.min(end + Number(string), this.bytes.length) - at, colors[t.kind], 'index', `${count} × ${stride} B`,
      [{ key: 'Length', value: String(count), offset: at, length: 4 }]);
    this.annotate(t, slot, `${hexOffset(at)} · ${count} ${string ? 'bytes' : 'elements'}`, ref, 4);
    if (end + Number(string) > this.bytes.length) {
      region.summary += ' · truncated';
      this.report('VECTOR_OUT_OF_BOUNDS', `${t.body.name}.${name} declares ${count} elements beyond the file.`, at, 4);
      return;
    }
    if (string && this.bytes[end] !== 0) {
      this.report('UNTERMINATED_STRING', `${name} is missing its NUL terminator.`, end, 1);
    }
    return { start: at + 4, count };
  }

  private string(t: Table, slot: number) {
    const v = this.vector(t, slot, 1, true);
    if (!v) return '';
    const preview = this.bytes.subarray(v.start, v.start + Math.min(v.count, 256));
    const value = decoder.decode(preview) + (v.count > 256 ? '…' : '');
    const region = this.regions[this.regions.length - 1];
    region.summary = value;
    if (v.count) region.fields!.push({ key: 'Text', value, offset: v.start, length: v.count });
    return value;
  }

  private ints(t: Table, slot: number, tensorCount?: number, optional = false) {
    const values: number[] = [];
    const v = this.vector(t, slot, 4);
    if (!v) return values;
    const count = Math.min(v.count, this.elementsLeft);
    this.elementsLeft -= count;
    if (count < v.count) this.limit(v.start - 4);
    for (let i = 0; i < count; i++) {
      const at = v.start + i * 4;
      const value = this.view.getInt32(at, true);
      values.push(value);
      if (i < 16) {
        this.regions[this.regions.length - 1].fields!.push({
          key: `[${i}]`, value: String(value), offset: at, length: 4,
        });
      }
      if (tensorCount !== undefined && !(optional && value === -1) && (value < 0 || value >= tensorCount)) {
        this.report('INVALID_TENSOR_INDEX', `${t.body.name} references tensor ${value} of ${tensorCount}.`, at, 4);
      }
    }
    return values;
  }

  private each(t: Table, slot: number, kind: Kind, visit: (child: Table, index: number) => void) {
    const v = this.vector(t, slot, 4);
    if (!v) return 0;
    for (let i = 0; i < v.count; i++) {
      const ref = v.start + i * 4;
      if (this.tablesLeft <= 0) {
        this.limit(ref);
        break;
      }
      const child = this.table(ref, kind, `${t.body.id}/${kind}${i}`, `${kind} [${i}]`);
      if (child) visit(child, i);
    }
    return v.count;
  }

  private readCode(t: Table, index: number) {
    const legacy = this.scalar(t, 0, 'i8');
    const custom = this.string(t, 1);
    const version = this.scalar(t, 2, 'i32', 1);
    const builtin = Math.max(legacy, this.scalar(t, 3, 'i32'));
    const name = builtin === 32 && custom ? custom : builtinNames[builtin] ?? `Builtin ${builtin}`;
    if (builtin === 32) {
      const flex = custom.startsWith('Flex');
      const fields = t.body.fields!;
      const source = fields.find(f => f.key === 'custom_code')
        ?? fields.find(f => f.key === 'builtin_code')
        ?? fields.find(f => f.key === 'deprecated_builtin_code');
      this.report(flex ? 'FLEX_OPERATOR' : 'CUSTOM_OPERATOR',
        flex ? `${name} requests a TensorFlow kernel through the Flex delegate.`
          : `${name} requests a runtime-registered custom kernel.`,
        source?.offset ?? t.body.start, source?.length ?? 4, 'warning');
    }
    t.body.summary = `${name} · kernel version ${version}`;
    this.data.codes.push({ index, name, builtin, version });
    this.codeNames.set(index, name);
  }

  private readBuffer(t: Table) {
    const v = this.vector(t, 0, 1);
    if (v?.count) this.payload(t, v.start, v.count, 'Inline data');
    this.externalRange(t, 1, 2);
  }

  private externalRange(t: Table, offsetSlot: number, sizeSlot: number) {
    const offsetAt = this.field(t, offsetSlot, 8);
    const sizeAt = this.field(t, sizeSlot, 8);
    const offset = offsetAt === undefined ? 0n : this.view.getBigUint64(offsetAt, true);
    const size = sizeAt === undefined ? 0n : this.view.getBigUint64(sizeAt, true);
    if (offsetAt !== undefined) this.annotate(t, offsetSlot, String(offset), offsetAt, 8);
    if (sizeAt !== undefined) this.annotate(t, sizeSlot, String(size), sizeAt, 8);
    if (offset === 0n && size === 0n) return;
    const end = offset + size;
    const at = offsetAt ?? sizeAt!;
    if (end > maxUint64) {
      this.report('BUFFER_RANGE_OVERFLOW', `${t.body.name} offset + size exceeds uint64.`, at, 8);
    } else if (offset <= 1n || end > BigInt(this.bytes.length)) {
      this.report('BUFFER_OUT_OF_BOUNDS', `${t.body.name} external range [${offset}, ${end}) is invalid for this file.`, at, 8);
    } else if (size) {
      this.payload(t, Number(offset), Number(size), 'External data');
    }
  }

  private payload(t: Table, start: number, size: number, label: string) {
    this.region(t.body.id + '/' + label, `${t.body.name} · ${label}`, start, size, 7, 'payload',
      `${size} bytes of ${t.kind === 'Buffer' ? 'tensor storage' : 'custom options'}`);
  }

  private readGraph(t: Table, index: number) {
    const graph: Subgraph = {
      id: t.body.id, index, name: this.string(t, 4), tensors: [], operators: [], inputs: [], outputs: [],
    };
    const tensorCount = this.each(t, 0, 'Tensor', (tensor, i) => {
      const shape = this.ints(tensor, 0);
      const typeId = this.scalar(tensor, 1, 'i8');
      const type = tensorTypes[typeId] ?? `Type ${typeId}`;
      const buffer = this.scalar(tensor, 2, 'u32');
      if (buffer >= this.data.bufferCount) {
        const at = this.field(tensor, 2, 4) ?? tensor.body.start;
        this.report('INVALID_BUFFER_INDEX', `Tensor ${i} references buffer ${buffer} of ${this.data.bufferCount}.`, at, 4);
      }
      const name = this.string(tensor, 3);
      const dimensions = shape.slice(0, 8).join(' × ') + (shape.length > 8 ? '…' : '');
      tensor.body.summary = `${name || 'Unnamed tensor'} · ${type} [${dimensions}] · buffer ${buffer}`;
      graph.tensors.push({ id: tensor.body.id, index: i, name, type, shape, buffer });
    });
    graph.inputs = this.ints(t, 1, tensorCount);
    graph.outputs = this.ints(t, 2, tensorCount);
    this.each(t, 3, 'Operator', (op, i) => {
      const opcode = this.scalar(op, 0, 'u32');
      const name = this.codeNames.get(opcode) ?? `Opcode [${opcode}]`;
      if (opcode >= this.codeCount) {
        const at = this.field(op, 0, 4) ?? op.body.start;
        this.report('INVALID_OPCODE_INDEX', `Operator ${i} references opcode ${opcode} of ${this.codeCount}.`, at, 4);
      }
      const inputs = this.ints(op, 1, tensorCount, true);
      const outputs = this.ints(op, 2, tensorCount);
      this.externalRange(op, 9, 10);
      op.body.summary = `${name} · ${inputs.length} inputs → ${outputs.length} outputs`;
      graph.operators.push({ id: op.body.id, index: i, name, opcode, inputs, outputs });
    });
    this.data.graphs.push(graph);
  }

  parse(): ParsedFile {
    const length = this.bytes.length;
    if (length) this.region('header', 'FlatBuffer header', 0, Math.min(8, length), 1, 'header', 'Root offset and file identifier');
    if (length < 8) {
      this.report('TRUNCATED_HEADER', 'The TFL3 header requires eight bytes.', 0, 8);
    } else if (!detectTflite(this.bytes)) {
      this.report('INVALID_IDENTIFIER', 'Expected the TFL3 identifier at bytes 4–7.', 4, 4);
    } else {
      this.regions[0].fields = [
        { key: 'Root offset', value: hexOffset(this.u32(0)), offset: 0, length: 4 },
        { key: 'Identifier', value: 'TFL3', offset: 4, length: 4 },
      ];
      const root = this.table(0, 'Model', 'model', 'Model');
      if (root) {
        this.data.version = this.scalar(root, 0, 'u32');
        if (this.data.version !== 3) {
          this.report('SCHEMA_VERSION', `Expected model version 3, found ${this.data.version}.`,
            this.field(root, 0, 4) ?? root.body.start, 4, 'warning');
        }
        this.string(root, 3);
        this.codeCount = this.each(root, 1, 'OperatorCode', (t, i) => this.readCode(t, i));
        this.data.bufferCount = this.each(root, 4, 'Buffer', t => this.readBuffer(t));
        this.each(root, 2, 'SubGraph', (t, i) => this.readGraph(t, i));
      }
    }
    // Count the union of storage ranges. Multiple buffers may refer to the same bytes.
    let storage = 0;
    let until = 0;
    this.regions.sort((a, b) => a.start - b.start || a.end - b.end);
    for (const r of this.regions) {
      if (r.category !== 'payload') continue;
      storage += Math.max(0, r.end + 1 - Math.max(until, r.start));
      until = Math.max(until, r.end + 1);
    }
    const { version, graphs, codes } = this.data;
    return {
      formatId: 'tflite', formatName: 'TensorFlow Lite Model',
      summary: version === undefined ? 'Model header or root table is unreadable.'
        : `Schema v${version} · ${graphs.length} subgraphs · ${codes.length} operator codes · ${this.data.bufferCount} buffers`,
      regions: this.regions, diagnostics: this.diagnostics, data: this.data,
      bloat: [
        { label: 'Buffer payloads', bytes: storage, colorIndex: 7 },
        { label: 'Structure & other bytes', bytes: length - storage, colorIndex: 2 },
      ],
    };
  }
}

export function parseTflite(bytes: Uint8Array): ParsedFile {
  return new ModelReader(bytes).parse();
}
