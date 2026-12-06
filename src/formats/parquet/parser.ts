import type { BloatSlice, ByteRegion, ColorIndex, DecodedField, ParsedFile } from '../../core/types';

// Compact-protocol values retain their wire locations. Binary values (including
// statistics and key/value metadata) remain views into the original file.
interface Value {
  start: number;
  end: number;
  number?: number;
  binary?: Uint8Array;
  list?: Value[];
  fields?: Map<number, Value>;
}

class WireError extends Error {
  constructor(message: string, readonly offset: number) {
    super(message);
  }
}

class CompactReader {
  constructor(
    readonly bytes: Uint8Array,
    public pos: number,
    readonly limit: number,
    readonly budget: { left: number },
  ) {}

  private take(count: number): number {
    const start = this.pos;
    if (count > this.limit - start) throw new WireError('Truncated Thrift value', start);
    this.pos += count;
    return start;
  }

  private byte(): number {
    return this.bytes[this.take(1)];
  }

  private varint(): bigint {
    let value = 0n;
    for (let shift = 0n; shift <= 63n; shift += 7n) {
      const byte = this.byte();
      if (shift === 63n && byte > 1) break;
      value |= BigInt(byte & 127) << shift;
      if (byte < 128) return value;
    }
    throw new WireError('Oversized compact integer', this.pos - 1);
  }

  private integer(): number {
    const raw = this.varint();
    return Number((raw >> 1n) ^ -(raw & 1n));
  }

  value(type = 12, depth = 0, field = false): Value {
    const start = this.pos;
    if (--this.budget.left < 0 || depth > 40) {
      throw new WireError('Compact metadata inspection limit reached', start);
    }
    const node: Value = { start, end: start };
    switch (type) {
      case 1:
      case 2:
        if (!field) this.take(1);
        break;
      case 3:
        this.take(1);
        break;
      case 4:
      case 5:
      case 6:
        node.number = this.integer();
        break;
      case 7:
        this.take(8);
        break;
      case 8: {
        const count = Number(this.varint());
        const first = this.take(count);
        node.binary = this.bytes.subarray(first, this.pos);
        break;
      }
      case 9:
      case 10: {
        const header = this.byte();
        const shortCount = header >> 4;
        const count = shortCount === 15 ? Number(this.varint()) : shortCount;
        node.list = [];
        for (let i = 0; i < count; i++) {
          node.list.push(this.value(header & 15, depth + 1));
        }
        break;
      }
      case 11: {
        const count = Number(this.varint());
        if (count > 0) {
          const types = this.byte();
          for (let i = 0; i < count; i++) {
            this.value(types >> 4, depth + 1);
            this.value(types & 15, depth + 1);
          }
        }
        break;
      }
      case 12: {
        node.fields = new Map();
        let id = 0;
        for (let header = this.byte(); header !== 0; header = this.byte()) {
          const delta = header >> 4;
          id = delta ? id + delta : this.integer();
          node.fields.set(id, this.value(header & 15, depth + 1, true));
        }
        break;
      }
      default:
        throw new WireError('Unknown compact wire type', start);
    }
    node.end = Math.max(start, this.pos - 1);
    return node;
  }
}

function integer(node: Value, id: number): number {
  const item = node.fields?.get(id);
  const n = item?.number;
  if (n === undefined || !Number.isSafeInteger(n) || n < 0) {
    throw new WireError(`Missing or invalid numeric field ${id}`, item?.start ?? node.start);
  }
  return n;
}

function list(node: Value, id: number): Value[] {
  const item = node.fields?.get(id);
  if (!item?.list) throw new WireError(`Missing list field ${id}`, item?.start ?? node.start);
  return item.list;
}

function numericField(node: Value, id: number, key: string): DecodedField {
  const value = String(integer(node, id));
  const item = node.fields!.get(id)!;
  return { key, value, offset: item.start, length: item.end - item.start + 1 };
}

function region(id: string, name: string, start: number, end: number,
  colorIndex: ColorIndex, category: ByteRegion['category'], summary: string): ByteRegion {
  return { id, name, start, end, colorIndex, category, summary };
}

function magic(bytes: Uint8Array, at: number): boolean {
  return bytes[at] === 80 && bytes[at + 1] === 65 &&
    bytes[at + 2] === 82 && bytes[at + 3] === 49;
}

export function detectParquet(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes.length >= 12 && magic(bytes, 0) && magic(bytes, bytes.length - 4);
}

export interface GroupLayout {
  record: ByteRegion;
  chunks: ByteRegion[];
}

interface Chunk {
  region: ByteRegion;
  group: GroupLayout;
  dataOffset: number;
  dictionaryOffset?: number;
}

const decoder = new TextDecoder();
const codecs = ['Uncompressed', 'Snappy', 'Gzip', 'LZO', 'Brotli', 'LZ4', 'Zstd', 'LZ4 raw'];
const pageNames = ['Data page', 'Index page', 'Dictionary page', 'Data page V2'];

export function parseParquet(bytes: Uint8Array): ParsedFile {
  const groups: GroupLayout[] = [];
  const result: ParsedFile = {
    formatId: 'parquet', formatName: 'Apache Parquet', summary: 'Incomplete Parquet layout',
    regions: [], diagnostics: [], bloat: [], data: { groups },
  };
  const size = bytes.length;
  const totals = new Map<string, BloatSlice>();
  function account(r: ByteRegion, label = r.name) {
    const slice = totals.get(label) ?? { label, bytes: 0, colorIndex: r.colorIndex, regionId: r.id };
    slice.bytes += r.end - r.start + 1;
    totals.set(label, slice);
    result.bloat = Array.from(totals.values());
  }
  function add(r: ByteRegion, label?: string) {
    result.regions.push(r);
    account(r, label);
  }
  function report(code: string, message: string, start: number, end = start) {
    result.diagnostics.push({ severity: 'error', code, message,
      ...(size ? { start: Math.min(start, size - 1), end: Math.min(end, size - 1) } : {}) });
  }
  function failure(code: string, err: unknown, end: number) {
    if (!(err instanceof WireError)) throw err;
    report(code, err.message, Math.min(err.offset, end));
  }
  function unknown(start: number, end: number) {
    if (start <= end) add(region(`other-${start}`, 'Other body bytes', start, end, 8, 'payload',
      'Bytes outside the mapped local column chunks. May include indexes or auxiliary metadata.'));
  }

  if (size) add(region('header', 'Header magic', 0, Math.min(3, size - 1), 1, 'header',
    magic(bytes, 0) ? 'PAR1' : 'Missing PAR1 signature'), 'Framing');
  if (!magic(bytes, 0)) report('HEADER_MAGIC', 'Expected opening PAR1 signature.', 0, 3);
  if (size < 12) {
    report('TRUNCATED_FILE', 'Parquet framing needs at least 12 bytes.', Math.max(0, size - 1));
    unknown(4, size - 1);
    return result;
  }

  const lengthAt = size - 8;
  const length = new DataView(bytes.buffer, bytes.byteOffset, size).getUint32(lengthAt, true);
  const footerAt = lengthAt - length;
  const lengthRegion = region('length', 'Footer length', lengthAt, lengthAt + 3, 2, 'trailer',
    `${length} bytes of footer metadata`);
  lengthRegion.fields = [{ key: 'Metadata length (uint32 LE)', value: String(length), offset: lengthAt, length: 4 }];
  add(lengthRegion, 'Framing');
  const closing = magic(bytes, size - 4);
  add(region('tail', 'Footer magic', size - 4, size - 1, 1, 'trailer',
    closing ? 'PAR1' : 'Missing PAR1 signature'), 'Framing');
  if (!closing) report('FOOTER_MAGIC', 'Expected closing PAR1 signature.', size - 4, size - 1);
  if (length === 0 || footerAt < 4) {
    report('FOOTER_LENGTH', 'Metadata length must fit between header and trailer.', lengthAt, lengthAt + 3);
    unknown(4, lengthAt - 1);
    return result;
  }

  const footer = region('footer', 'File metadata', footerAt, lengthAt - 1, 2, 'metadata', 'Compact Thrift FileMetaData');
  add(footer);
  footer.children = [];
  const budget = { left: 250_000 };
  const chunks: Chunk[] = [];
  try {
    const reader = new CompactReader(bytes, footerAt, lengthAt, budget);
    const meta = reader.value();
    const rows = integer(meta, 3);
    const rowGroups = list(meta, 4);
    list(meta, 2);
    footer.fields = [numericField(meta, 1, 'Version'), numericField(meta, 3, 'Rows')];
    result.summary = `${rows} rows in ${rowGroups.length} row groups · ${length} B footer`;
    for (const [g, rg] of rowGroups.entries()) {
      const columns = list(rg, 1);
      const record = region(`rg-${g}`, `Row group ${g + 1}`, rg.start, rg.end, 3, 'metadata',
        `${integer(rg, 3)} rows · ${columns.length} columns`);
      record.fields = [numericField(rg, 3, 'Rows'), numericField(rg, 2, 'Uncompressed bytes')];
      const group: GroupLayout = { record, chunks: [] };
      groups.push(group);
      footer.children.push(record);
      for (const [c, column] of columns.entries()) {
        try {
          if (column.fields?.get(1)?.binary?.length) continue; // External file.
          const md = column.fields?.get(3);
          if (!md) throw new WireError('Column metadata unavailable', column.start);
          const path = list(md, 3).slice(0, 32).map(part =>
            decoder.decode(part.binary?.subarray(0, 128))).join('.');
          const dataOffset = integer(md, 9);
          const dictionaryOffset = md.fields?.has(11) ? integer(md, 11) : undefined;
          const start = dictionaryOffset ?? dataOffset;
          const count = integer(md, 7);
          if (count === 0 && integer(md, 5) === 0) continue;
          if (start < 4 || count > footerAt - start || dataOffset < start || dataOffset >= start + count) {
            throw new WireError('Column offsets or compressed size exceed the local chunk bounds', md.start);
          }
          const codec = integer(md, 4);
          const chunk = region(`rg-${g}-col-${c}`, path || `Column ${c + 1}`, start, start + count - 1,
            4, 'payload', `${integer(md, 5)} values · ${codecs[codec] ?? `codec ${codec}`}`);
          chunk.fields = [numericField(md, 5, 'Values'), numericField(md, 6, 'Uncompressed bytes'),
            numericField(md, 7, 'Compressed bytes'), numericField(md, 9, 'First data page')];
          if (dictionaryOffset !== undefined) chunk.fields.push(numericField(md, 11, 'Dictionary offset'));
          chunks.push({ region: chunk, group, dataOffset, dictionaryOffset });
        } catch (err) {
          failure('COLUMN_METADATA', err, column.end);
        }
      }
    }
  } catch (err) {
    failure('FOOTER_METADATA', err, footer.end);
  }

  let cursor = 4;
  for (const item of chunks.sort((a, b) => a.region.start - b.region.start)) {
    const chunk = item.region;
    if (chunk.start < cursor) {
      report('OVERLAPPING_CHUNKS', 'Column chunk overlaps an earlier chunk.', chunk.start, chunk.end);
      continue;
    }
    unknown(cursor, chunk.start - 1);
    cursor = chunk.end + 1;
    result.regions.push(chunk);
    item.group.chunks.push(chunk);
    chunk.children = [];
    const reader = new CompactReader(bytes, chunk.start, cursor, budget);
    let sawData = false;
    while (reader.pos < cursor) {
      const start = reader.pos;
      try {
        const header = reader.value();
        const type = integer(header, 1);
        const compressed = integer(header, 3);
        const end = reader.pos + compressed - 1;
        if (end >= cursor) throw new WireError('Page body extends beyond its column chunk', header.fields!.get(3)!.start);
        const name = pageNames[type] ?? `Page type ${type}`;
        if (type === 2 && item.dictionaryOffset !== start ||
            start === item.dictionaryOffset && type !== 2) {
          report('DICTIONARY_OFFSET', 'Dictionary page disagrees with the footer offset.', start);
        }
        if (!sawData && (type === 0 || type === 3)) {
          if (start !== item.dataOffset) report('DATA_OFFSET', 'First data page disagrees with the footer offset.', start);
          sawData = true;
        }
        const page = region(`page-${start}`, name, start, end, type === 2 ? 6 : 5, 'payload',
          `${reader.pos - start} B header · ${compressed} B body`);
        page.fields = [numericField(header, 2, 'Uncompressed body'), numericField(header, 3, 'Compressed body')];
        chunk.children.push(page);
        account(page, pageNames[type] ?? 'Other pages');
        reader.pos = end + 1;
      } catch (err) {
        failure('PAGE_HEADER', err, chunk.end);
        const rest = region(`damaged-${start}`, 'Unresolved chunk bytes', start, chunk.end, 8, 'payload',
          'Page boundaries could not be resolved within this chunk.');
        chunk.children.push(rest);
        account(rest);
        break;
      }
    }
  }
  unknown(cursor, footerAt - 1);
  result.regions.sort((a, b) => a.start - b.start);
  return result;
}
