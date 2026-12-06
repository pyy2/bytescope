import type {
  ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile,
} from '../../core/types';

const magic = [65, 82, 82, 79, 87, 49];
const decoder = new TextDecoder();
const typeNames = [
  'None', 'Null', 'Int', 'FloatingPoint', 'Binary', 'Utf8', 'Bool', 'Decimal', 'Date',
  'Time', 'Timestamp', 'Interval', 'List', 'Struct', 'Union', 'FixedSizeBinary',
  'FixedSizeList', 'Map', 'Duration', 'LargeBinary', 'LargeUtf8', 'LargeList',
  'RunEndEncoded', 'BinaryView', 'Utf8View', 'ListView', 'LargeListView',
];

function hasMagic(bytes: Uint8Array, at: number) {
  return magic.every((value, i) => bytes[at + i] === value);
}

export function detectArrow(bytes: Uint8Array, _fileName?: string): boolean {
  return hasMagic(bytes, 0);
}

class InvalidData extends Error {
  constructor(readonly offset: number, message: string) {
    super(message);
  }
}

// All addresses are file-relative. Relative pointers must stay in this FlatBuffer,
// even when the underlying DataView also contains the batch body and footer.
class Metadata {
  constructor(readonly view: DataView, readonly start: number, readonly end: number) {}

  check(at: number, width: number, source = at) {
    if (at < this.start || at + width > this.end) {
      throw new InvalidData(source, 'Metadata reference extends outside its FlatBuffer.');
    }
    return at;
  }

  pointer(at: number) {
    const delta = this.view.getUint32(this.check(at, 4), true);
    if (delta < 4) throw new InvalidData(at, 'Invalid FlatBuffers relative pointer.');
    return this.check(at + delta, 4, at);
  }

  field(table: number, slot: number, width: number) {
    const vt = table - this.view.getInt32(this.check(table, 4), true);
    this.check(vt, 4, table);
    const size = this.view.getUint16(vt, true);
    const objectSize = this.view.getUint16(vt + 2, true);
    if (size < 4 || size % 2 || objectSize < 4) {
      throw new InvalidData(vt, 'Invalid FlatBuffers table dimensions.');
    }
    this.check(vt, size);
    this.check(table, objectSize);
    const entry = 4 + slot * 2;
    if (entry >= size) return 0;
    const offset = this.view.getUint16(vt + entry, true);
    if (!offset) return 0;
    if (offset < 4 || offset + width > objectSize) {
      throw new InvalidData(vt + entry, 'Field exceeds its table.');
    }
    return table + offset;
  }

  child(table: number, slot: number) {
    const at = this.field(table, slot, 4);
    if (!at) throw new InvalidData(table, 'Required metadata table is absent.');
    return this.pointer(at);
  }

  vector(table: number, slot: number, stride: number) {
    const at = this.field(table, slot, 4);
    if (!at) return { first: 0, count: 0 };
    const vector = this.pointer(at);
    const count = this.view.getUint32(vector, true);
    this.check(vector + 4, count * stride, vector);
    if (count > 16384) throw new InvalidData(vector, 'Vector exceeds the inspection limit.');
    return { first: vector + 4, count };
  }

  long(at: number) {
    if (!at) return 0;
    const value = Number(this.view.getBigInt64(this.check(at, 8), true));
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new InvalidData(at, 'Length or offset is outside the supported byte range.');
    }
    return value;
  }
}

function schemaFields(meta: Metadata, schema: number, bytes: Uint8Array): DecodedField[] {
  const vector = meta.vector(schema, 1, 4);
  const fields: DecodedField[] = [];
  for (let i = 0; i < vector.count; i++) {
    const field = meta.pointer(vector.first + i * 4);
    const nameSlot = meta.field(field, 0, 4);
    let name = '';
    if (nameSlot) {
      const string = meta.pointer(nameSlot);
      const length = meta.view.getUint32(string, true);
      meta.check(string + 4, length, string);
      const preview = Math.min(length, 160);
      name = decoder.decode(bytes.subarray(string + 4, string + 4 + preview));
      if (preview < length) name += '…';
    }
    const tag = meta.field(field, 2, 1);
    const type = tag ? bytes[tag] : 0;
    let label = typeNames[type] ?? `Type ${type}`;
    if (type === 2) {
      const integer = meta.child(field, 3);
      const width = meta.field(integer, 0, 4);
      const signed = meta.field(integer, 1, 1);
      label = `${signed && bytes[signed] ? 'Int' : 'Uint'}${width ? meta.view.getInt32(width, true) : 0}`;
    }
    fields.push({ key: name || `Column ${i + 1}`, value: label, offset: tag || field, length: tag ? 1 : 4 });
  }
  return fields;
}

export interface ArrowMessage {
  start: number;
  body: number;
  end: number; // exclusive
  name: string;
  buffers: { offset: number; size: number; descriptor: number; target: string }[];
}

export interface ArrowData {
  messages: ArrowMessage[];
  columns: DecodedField[];
  schemaRegionId?: string;
}

export function parseArrow(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const messages: ArrowMessage[] = [];
  const data: ArrowData = { messages, columns: [] };
  let inspectedBuffers = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const size = bytes.length;

  function issue(code: string, message: string, offset: number, width = 1) {
    const start = Math.max(0, Math.min(size - 1, offset));
    diagnostics.push({
      code, message, severity: code === 'BUFFER_ALIGNMENT' ? 'warning' : 'error',
      ...(size ? { start, end: Math.min(size - 1, start + width - 1) } : {}),
    });
  }

  function region(name: string, start: number, stop: number, category: ByteRegion['category'],
    colorIndex: ColorIndex, summary: string, fields?: DecodedField[]) {
    if (regions.length >= 32768) throw new InvalidData(start, 'File exceeds the region inspection limit.');
    const entry = { id: `arrow-${start}`, name, start, end: stop - 1, category, colorIndex, summary, fields };
    if (start < stop) regions.push(entry);
    return entry;
  }

  function readFile() {
    if (!detectArrow(bytes)) {
      issue('ARROW_MAGIC', 'Expected the six-byte ARROW1 signature.', 0, 6);
      return;
    }
    region('ARROW1', 0, 6, 'header', 1, 'Arrow IPC file signature.');
    region('Header padding', 6, Math.min(8, size), 'padding', 8, 'Aligns the first IPC message.');
    let limit = size;
    const lengthAt = size - 10;
    if (lengthAt >= 8 && hasMagic(bytes, size - 6)) {
      const length = view.getInt32(lengthAt, true);
      if (length < 4 || length > lengthAt - 8) {
        issue('FOOTER_LENGTH', 'Footer length points outside the file.', lengthAt, 4);
        return;
      }
      limit = lengthAt - length;
    } else {
      issue('TRUNCATED_FILE', 'Missing footer length or closing ARROW1 signature.', size - 6, 6);
    }

    let pos = 8;
    while (pos < limit) {
      const start = pos;
      if (pos + 4 > limit) throw new InvalidData(pos, 'Incomplete IPC prefix.');
      if (view.getUint32(pos, true) === 0xffffffff) {
        region('Continuation', pos, pos + 4, 'header', 1, '0xFFFFFFFF IPC continuation marker.');
        pos += 4;
      }
      if (pos + 4 > limit) throw new InvalidData(pos, 'Missing IPC metadata length.');
      const length = view.getInt32(pos, true);
      region(length === 0 ? 'End of stream' : 'Metadata length', pos, pos + 4, 'header', 1, `${length} bytes`);
      pos += 4;
      if (length === 0) {
        if (pos < limit && limit !== size) issue('AFTER_EOS', 'Unexpected bytes before the footer.', pos, limit - pos);
        break;
      }
      if (length < 4 || length > limit - pos) throw new InvalidData(pos - 4, 'Invalid IPC metadata length.');
      const body = pos + length;
      const meta = new Metadata(view, pos, body);
      const root = meta.pointer(pos);
      const tagAt = meta.field(root, 1, 1);
      const tag = tagAt ? bytes[tagAt] : 0;
      const name = ['Unknown', 'Schema', 'DictionaryBatch', 'RecordBatch', 'Tensor', 'SparseTensor'][tag];
      if (!tag || !name) throw new InvalidData(tagAt || root, 'Unrecognized IPC message type.');
      const header = meta.child(root, 2);
      const bodySlot = meta.field(root, 3, 8);
      const bodySize = meta.long(bodySlot);
      if (bodySize > limit - body) throw new InvalidData(bodySlot, 'Batch body exceeds the message area.');
      const end = body + bodySize;
      if (body % 8 || end % 8) issue('MESSAGE_ALIGNMENT', 'IPC message boundary is off the 8-byte grid.', pos - 4, 4);
      const message: ArrowMessage = { name, start, body, end, buffers: [] };
      messages.push(message);
      const info = region(name, pos, body, 'metadata', tag === 1 ? 2 : 3, `${name} FlatBuffer metadata.`, []);
      if (tag === 1) {
        info.fields = schemaFields(meta, header, bytes);
        data.columns = info.fields;
        data.schemaRegionId = info.id;
      }
      let cursor = body;
      if (tag === 2 || tag === 3) {
        const batch = tag === 2 ? meta.child(header, 1) : header;
        const rowsAt = meta.field(batch, 0, 8);
        const rows = meta.long(rowsAt);
        const buffers = meta.vector(batch, 2, 16);
        inspectedBuffers += buffers.count;
        if (inspectedBuffers > 32768) throw new InvalidData(batch, 'File exceeds the buffer inspection limit.');
        info.fields = [{ key: 'Rows', value: String(rows), offset: rowsAt || undefined },
          { key: 'Buffers', value: String(buffers.count) }];
        for (let i = 0; i < buffers.count; i++) {
          const entry = buffers.first + i * 16;
          const offset = meta.long(entry);
          const size = meta.long(entry + 8);
          if (offset > bodySize || size > bodySize - offset || body + offset < cursor) {
            throw new InvalidData(entry, 'Buffer overlaps its predecessor or exceeds the batch body.');
          }
          if (offset % 8) issue('BUFFER_ALIGNMENT', `Buffer ${i} begins at +${offset}, off the 8-byte grid.`, entry, 8);
          region('Buffer padding', cursor, body + offset, 'padding', 8, 'Gap before the next buffer.');
          cursor = body + offset + size;
          const buffer = region(`Buffer ${i}`, body + offset, cursor, 'payload', 4 + i % 4 as ColorIndex,
            `${size} bytes at body offset +${offset}.`);
          message.buffers.push({ offset, size, descriptor: entry, target: size ? buffer.id : info.id });
        }
        region('Body padding', cursor, end, 'padding', 8, 'Trailing batch alignment bytes.');
      } else {
        region('Message body', body, end, 'payload', 4, `${bodySize} bytes`);
      }
      pos = end;
    }

    if (limit === size) return;
    const footer = new Metadata(view, limit, lengthAt);
    const root = footer.pointer(limit);
    const footerColumns = schemaFields(footer, footer.child(root, 1), bytes);
    const fields: DecodedField[] = [];
    const indexedBatches = messages.filter(m => m.name === 'RecordBatch' || m.name === 'DictionaryBatch');
    const byOffset = new Map(indexedBatches.map(message => [message.start, message]));
    for (const [slot, kind] of [[2, 'DictionaryBatch'], [3, 'RecordBatch']] as const) {
      const blocks = footer.vector(root, slot, 24);
      fields.push({ key: kind + ' blocks', value: String(blocks.count) });
      for (let i = 0; i < blocks.count; i++) {
        const entry = blocks.first + i * 24;
        const message = byOffset.get(footer.long(entry));
        if (message?.name !== kind || message.body - message.start !== view.getInt32(entry + 8, true)
          || message.end - message.body !== footer.long(entry + 16)) {
          issue('FOOTER_BLOCK', `Footer ${kind} block does not match its message.`, entry, 24);
        }
        if (message) byOffset.delete(message.start);
      }
    }
    if (byOffset.size) issue('FOOTER_INDEX', 'Footer index omits a batch message.', limit, 4);
    const footerRegion = region('Footer', limit, lengthAt, 'index', 7, 'Schema and random-access batch index.', fields);
    if (!data.schemaRegionId) {
      // Some IPC writers store the schema exclusively in the footer.
      data.columns = footerColumns;
      data.schemaRegionId = footerRegion.id;
      fields.push(...footerColumns);
    }
    region('Footer length', lengthAt, lengthAt + 4, 'trailer', 7, `${lengthAt - limit} bytes`);
    region('Closing ARROW1', lengthAt + 4, size, 'trailer', 1, 'Trailing file signature.');
  }

  try {
    readFile();
  } catch (error) {
    if (!(error instanceof InvalidData)) throw error;
    issue('INVALID_IPC', error.message, error.offset);
  }
  return {
    formatId: 'arrow', formatName: 'Apache Arrow IPC',
    summary: `${messages.length} IPC messages · ${messages.filter(m => m.name === 'RecordBatch').length} record batches`,
    regions, diagnostics, data,
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  };
}
