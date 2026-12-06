import type { ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';

const imageBrands = new Set(['avif', 'heic', 'heix']);
const fourCC = (b: Uint8Array, p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);
const viewOf = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);

function boxSize(view: DataView, start: number, limit: number) {
  const short = view.getUint32(start);
  if (short === 1) {
    return limit - start < 16 ? NaN : Number(view.getBigUint64(start + 8));
  }
  return short || view.byteLength - start;
}

export function detectAvif(bytes: Uint8Array, _fileName?: string): boolean {
  if (bytes.length < 16 || fourCC(bytes, 4) !== 'ftyp') return false;
  const view = viewOf(bytes);
  const body = view.getUint32(0) === 1 ? 16 : 8;
  const size = boxSize(view, 0, bytes.length);
  if (!Number.isSafeInteger(size) || size < body + 8 || size > bytes.length || (size - body) % 4) {
    return false;
  }
  if (imageBrands.has(fourCC(bytes, body))) return true;
  for (let p = body + 8; p < size; p += 4) {
    if (imageBrands.has(fourCC(bytes, p))) return true;
  }
  return false;
}

export interface Extent {
  source: ByteRegion;
  offset: number;
  length: number;
  payload?: ByteRegion;
  issue?: string;
}

interface Location {
  region: ByteRegion;
  method: number;
  reference: number;
  base: number;
  count: number;
  extents: Extent[];
}

export interface ImageItem {
  id: number;
  info?: ByteRegion;
  associations?: ByteRegion;
  type?: string;
  protected?: boolean;
  location?: Location;
  properties: ByteRegion[];
  dimensions?: { width: number; height: number; region: ByteRegion };
}

export interface AvifData {
  brand?: string;
  handler?: ByteRegion;
  primary?: { id: number; region: ByteRegion };
  items: ImageItem[];
}

type Report = (code: string, message: string, start: number, end: number) => void;

function region(name: string, start: number, end: number, colorIndex: ColorIndex,
  category: ByteRegion['category'], summary: string, id = 'box-' + start): ByteRegion {
  return { id, name, start, end, colorIndex, category, summary, fields: [], children: [] };
}

// Each cursor is confined to one box. A malformed field stops only that box.
class FieldError extends Error {
  constructor(readonly code: string, message: string, readonly offset: number) {
    super(message);
  }
}

class Cursor {
  constructor(readonly bytes: Uint8Array, public pos: number, readonly box: ByteRegion) {}

  uint(width: number, key?: string, target = this.box): number {
    if (this.pos + width > this.box.end + 1) {
      throw new FieldError('SHORT_FIELD', `Incomplete ${key ?? 'field'} in ${this.box.name}.`, this.pos);
    }
    const start = this.pos;
    let value = 0;
    for (let i = 0; i < width; i++) value = value * 256 + this.bytes[this.pos++];
    if (!Number.isSafeInteger(value)) {
      throw new FieldError('LARGE_INTEGER', 'Value exceeds the addressable byte range.', start);
    }
    if (key && width) target.fields!.push({ key, value: String(value), offset: start, length: width });
    return value;
  }

  code(key: string): string {
    const start = this.pos;
    this.uint(4);
    const value = fourCC(this.bytes, start);
    this.box.fields!.push({ key, value, offset: start, length: 4 });
    return value;
  }

  full(maxVersion: number, minVersion = 0) {
    const start = this.pos;
    const version = this.uint(1, 'Version');
    const flags = this.uint(3, 'Flags');
    if (version < minVersion || version > maxVersion) {
      throw new FieldError('UNSUPPORTED_VERSION', `Unsupported ${this.box.name} version ${version}.`, start);
    }
    return { version, flags };
  }
}

const indexBoxes = new Set(['pitm', 'iloc', 'ipma', 'iinf', 'infe']);
function boxRegion(type: string, start: number, end: number) {
  if (type === 'ftyp') return region(type, start, end, 1, 'header', 'File type and compatible brands');
  if (type === 'mdat' || type === 'idat') return region(type, start, end, 5, 'payload', 'Stored item data');
  if (type === 'free' || type === 'skip') return region(type, start, end, 8, 'padding', 'Unused box space');
  if (indexBoxes.has(type)) return region(type, start, end, 3, 'index', 'Image item directory');
  return region(type, start, end, type === 'ispe' ? 4 : 2, 'metadata', `${type} box`);
}

function readLocations(c: Cursor, itemFor: (id: number) => ImageItem, step: () => void) {
  const { version } = c.full(2);
  const widths = c.uint(1, 'Offset and length widths');
  const extra = c.uint(1, 'Base and index widths');
  const offsetWidth = widths >> 4;
  const lengthWidth = widths & 15;
  const baseWidth = extra >> 4;
  const indexWidth = version > 0 ? extra & 15 : 0;
  if ([offsetWidth, lengthWidth, baseWidth, indexWidth].some(w => w !== 0 && w !== 4 && w !== 8)) {
    throw new FieldError('INVALID_WIDTH', 'iloc uses a field width other than 0, 4 or 8 bytes.', c.pos - 2);
  }

  const count = c.uint(version === 2 ? 4 : 2, 'Item count');
  for (let i = 0; i < count; i++) {
    step();
    const start = c.pos;
    const entry = region('Item location', start, start, 3, 'index', '', 'loc-' + start);
    const id = c.uint(version === 2 ? 4 : 2, 'Item ID', entry);
    const method = version ? c.uint(2, 'Construction method', entry) & 15 : 0;
    const reference = c.uint(2, 'Data reference index', entry);
    const base = c.uint(baseWidth, 'Base offset', entry);
    const extentCount = c.uint(2, 'Extent count', entry);
    entry.end = c.pos - 1;
    entry.summary = `Item #${id} · ${extentCount} extents`;
    c.box.children!.push(entry);
    const item = itemFor(id);
    const location: Location = { region: entry, method, reference, base, count: extentCount, extents: [] };
    item.location = location;
    if (extentCount > 1 && offsetWidth + lengthWidth + indexWidth === 0) {
      throw new FieldError('AMBIGUOUS_EXTENTS', 'Multiple extents have no encoded offsets, lengths or indices.', entry.end - 1);
    }
    for (let j = 0; j < extentCount; j++) {
      step();
      const p = c.pos;
      const descriptor = region(`Extent ${j + 1}`, p, p, 3, 'index', '', 'extent-' + p);
      c.uint(indexWidth, 'Extent index', descriptor);
      const offset = c.uint(offsetWidth, 'Extent offset', descriptor);
      const length = c.uint(lengthWidth, 'Extent length', descriptor);
      if (c.pos > p) {
        descriptor.end = c.pos - 1;
        descriptor.summary = `Base ${base} + offset ${offset} · length ${length}`;
        entry.end = descriptor.end;
        entry.children!.push(descriptor);
      }
      location.extents.push({ source: c.pos > p ? descriptor : entry, offset, length });
    }
  }
}

interface StorageBox {
  region: ByteRegion;
  body: number;
}

// Extents may split an OBU, even in the middle of its length field. Walk the
// logical item in extent order and attach each fragment to its physical bytes.
function mapObus(bytes: Uint8Array, payloads: ByteRegion[], report: Report, step: () => void) {
  if (!payloads.length) return;
  const names = ['Reserved', 'Sequence header', 'Temporal delimiter', 'Frame header',
    'Tile group', 'Metadata', 'Frame', 'Redundant frame header', 'Tile list'];
  let index = 0;
  let p = payloads[0].start;
  let left = payloads.reduce((sum, part) => sum + part.end - part.start + 1, 0);

  function advance(n: number) {
    p += n;
    left -= n;
    if (p > payloads[index].end) {
      index++;
      p = payloads[index]?.start ?? 0;
    }
  }

  function byte() {
    const value = bytes[p];
    advance(1);
    return value;
  }

  while (left > 0) {
    step();
    const first = index;
    const start = p;
    const header = byte();
    const type = (header >> 3) & 15;
    if (header & 0x81 || ((header & 4) && !left)) {
      report('INVALID_OBU_HEADER', 'Invalid AV1 OBU header.', start, start);
      return;
    }
    if (header & 4) byte();
    let length = left;
    if (header & 2) {
      length = 0;
      for (let k = 0; ; k++) {
        if (k === 8 || !left) {
          report('INVALID_OBU_SIZE', 'Unterminated AV1 OBU size.', start, start);
          return;
        }
        const b = byte();
        length += (b & 127) * 2 ** (7 * k);
        if (!(b & 128)) break;
      }
    }
    if (length > left) {
      report('SHORT_OBU', 'AV1 OBU extends beyond the item payload.', start, start);
      return;
    }
    while (length > 0) {
      const n = Math.min(length, payloads[index].end - p + 1);
      advance(n);
      length -= n;
    }
    const last = index === payloads.length || p === payloads[index].start ? index - 1 : index;
    const name = type === 15 ? 'Padding' : names[type] ?? 'Reserved';
    for (let k = first; k <= last; k++) {
      const parent = payloads[k];
      const a = k === first ? start : parent.start;
      const b = k === index ? p - 1 : parent.end;
      parent.children!.push(region(name, a, b, type === 6 ? 5 : 6, 'payload',
        `AV1 OBU type ${type} · ${b - a + 1} bytes`, `${parent.id}-obu-${a}`));
    }
  }
}

export function parseAvif(bytes: Uint8Array): ParsedFile {
  const view = viewOf(bytes);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: AvifData = { items: [] };
  const items = new Map<number, ImageItem>();
  const properties: ByteRegion[] = [];
  const dimensions = new Map<ByteRegion, NonNullable<ImageItem['dimensions']>>();
  const associations: { item: ImageItem; index: number; start: number; end: number }[] = [];
  const media: StorageBox[] = [];
  let internal: StorageBox | undefined;
  let meta: ByteRegion | undefined;
  let budget = 32_768;
  function step() {
    if (--budget < 0) throw new FieldError('INSPECTION_LIMIT', 'Item and box inspection limit reached.', 0);
  }

  const report: Report = (code, message, start, end) => {
    diagnostics.push({ code, message, severity: 'warning', start, end });
  };
  function itemFor(id: number) {
    let item = items.get(id);
    if (!item) {
      item = { id, properties: [] };
      items.set(id, item);
      data.items.push(item);
    }
    return item;
  }

  function decode(c: Cursor, parent?: string) {
    const box = c.box;
    const type = box.name;
    const body = c.pos;
    if (!parent && type === 'ftyp') {
      data.brand = c.code('Major brand');
      c.uint(4, 'Minor version');
      while (c.pos <= box.end) {
        step();
        c.code('Compatible brand');
      }
    } else if (!parent && type === 'mdat') {
      media.push({ region: box, body });
    } else if (!parent && type === 'meta') {
      if (meta) {
        report('DUPLICATE_META', 'More than one file-level meta box.', box.start, box.end);
        return;
      }
      meta = box;
      c.full(0);
      scan(c.pos, box.end + 1, box);
    } else if (parent === 'meta') {
      switch (type) {
        case 'hdlr': {
          c.full(0);
          c.uint(4);
          const handler = c.code('Handler type');
          for (let i = 0; i < 3; i++) c.uint(4);
          data.handler = box;
          box.summary = `${handler} handler`;
          if (handler !== 'pict') report('HANDLER_TYPE', 'Expected a picture handler.', body + 8, body + 11);
          break;
        }
        case 'pitm': {
          const { version } = c.full(1);
          const id = c.uint(version ? 4 : 2, 'Primary item ID');
          data.primary = { id, region: box };
          box.summary = `Primary image · item #${id}`;
          break;
        }
        case 'iloc':
          readLocations(c, itemFor, step);
          break;
        case 'idat':
          internal = { region: box, body };
          break;
        case 'iinf': {
          const { version } = c.full(1);
          const n = c.uint(version ? 4 : 2, 'Entry count');
          scan(c.pos, box.end + 1, box);
          if (box.children!.length !== n) report('ITEM_COUNT', 'Item info entry count mismatch.', body + 4, c.pos - 1);
          break;
        }
        case 'iprp':
          scan(body, box.end + 1, box);
          break;
      }
    } else if (parent === 'iinf' && type === 'infe') {
      const { version } = c.full(3, 2);
      const item = itemFor(c.uint(version === 3 ? 4 : 2, 'Item ID'));
      item.info = box;
      item.protected = c.uint(2, 'Protection index') !== 0;
      item.type = c.code('Item type');
      box.summary = `Item #${item.id} · ${item.type}`;
    } else if (parent === 'iprp' && type === 'ipco') {
      scan(body, box.end + 1, box);
    } else if (parent === 'iprp' && type === 'ipma') {
      const { version, flags } = c.full(1);
      const count = c.uint(4, 'Entry count');
      for (let i = 0; i < count; i++) {
        step();
        const p = c.pos;
        const entry = region('Property associations', p, p, 3, 'index', '', 'ipma-' + p);
        const item = itemFor(c.uint(version ? 4 : 2, 'Item ID', entry));
        const n = c.uint(1, 'Association count', entry);
        entry.summary = `Item #${item.id} · ${n} property associations`;
        entry.end = c.pos - 1;
        box.children!.push(entry);
        item.associations = entry;
        const wide = flags & 1;
        for (let j = 0; j < n; j++) {
          step();
          const start = c.pos;
          const raw = c.uint(wide ? 2 : 1);
          const index = raw & (wide ? 0x7fff : 0x7f);
          entry.end = c.pos - 1;
          entry.fields!.push({ key: 'Property index', value: String(index) + (raw !== index ? ' (essential)' : ''),
            offset: start, length: c.pos - start });
          if (index) associations.push({ item, index, start, end: c.pos - 1 });
        }
      }
    } else if (parent === 'ipco') {
      properties.push(box);
      if (type === 'ispe') {
        c.full(0);
        const width = c.uint(4, 'Width');
        const height = c.uint(4, 'Height');
        dimensions.set(box, { width, height, region: box });
        box.summary = `${width} × ${height} pixels`;
        if (!width || !height) report('EMPTY_IMAGE', 'Image dimensions must be positive.', body + 4, body + 11);
      }
    }
  }

  function scan(start: number, limit: number, parent?: ByteRegion) {
    let p = start;
    while (p < limit && budget >= 0) {
      if (limit - p < 8) {
        report('SHORT_BOX_HEADER', 'Incomplete ISO BMFF box header.', p, limit - 1);
        return;
      }
      const type = fourCC(bytes, p + 4);
      const header = view.getUint32(p) === 1 ? 16 : 8;
      const size = boxSize(view, p, limit);
      if (!Number.isSafeInteger(size) || size < header) {
        report('INVALID_BOX_SIZE', `Invalid size for ${type}.`, p, Math.min(limit, p + header) - 1);
        return;
      }
      const end = p + Math.min(size, limit - p) - 1;
      const box = boxRegion(type, p, end);
      (parent?.children ?? regions).push(box);
      box.fields!.push({ key: 'Type', value: type, offset: p + 4, length: 4 },
        { key: 'Box size', value: String(size), offset: header === 16 ? p + 8 : p, length: header === 16 ? 8 : 4 });
      if (size > limit - p) report('SHORT_BOX', `${type} declares ${size} bytes but only ${limit - p} remain.`, p, end);
      const cursor = new Cursor(bytes, p + header, box);
      try {
        step();
        decode(cursor, parent?.name);
      } catch (error) {
        if (!(error instanceof FieldError)) throw error;
        const offset = error.code === 'INSPECTION_LIMIT' ? cursor.pos : error.offset;
        report(error.code, error.message, Math.min(end, offset), end);
      }
      p = end + 1;
    }
  }

  scan(0, bytes.length);
  if (!detectAvif(bytes)) {
    diagnostics.push({ code: 'FILE_TYPE', severity: 'error', message: 'Expected an AVIF or HEIC file type box.',
      ...(bytes.length ? { start: 0, end: Math.min(bytes.length - 1, 15) } : {}) });
  }
  if (!meta && bytes.length) report('MISSING_META', 'Image item metadata is missing.', 0, regions[0]?.end ?? bytes.length - 1);
  if (meta && !data.primary) report('MISSING_PRIMARY', 'No primary item was declared.', meta.start, meta.end);
  if (meta && !data.handler) report('MISSING_HANDLER', 'No picture handler was found.', meta.start, meta.end);
  if (data.primary && !items.get(data.primary.id)?.info) {
    report('UNKNOWN_PRIMARY', 'Primary item ID has no item info entry.', data.primary.region.start, data.primary.region.end);
  }

  for (const a of associations) {
    const property = properties[a.index - 1];
    if (!property) {
      report('UNKNOWN_PROPERTY', `Item #${a.item.id} refers to missing property ${a.index}.`, a.start, a.end);
    } else {
      a.item.properties.push(property);
      const size = dimensions.get(property);
      if (size) a.item.dimensions = size;
    }
  }

  // mdat boxes are in file order. Extent tables need not be.
  function mediaAt(offset: number) {
    let lo = 0;
    let hi = media.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (media[mid].body <= offset) lo = mid + 1;
      else hi = mid;
    }
    return media[lo - 1];
  }

  for (const item of data.items) {
    const loc = item.location;
    if (!loc) {
      if (item.info && (item.type === 'av01' || item.type === 'hvc1')) {
        report('MISSING_LOCATION', `No location for coded image item #${item.id}.`, item.info.start, item.info.end);
      }
      continue;
    }
    const payloads: ByteRegion[] = [];
    for (const [i, extent] of loc.extents.entries()) {
      const { source } = extent;
      const idat = loc.method === 1;
      const relative = loc.base + extent.offset;
      const store = idat ? internal : mediaAt(relative);
      const start = relative + (idat && store ? store.body : 0);
      const limit = idat && store ? store.region.end + 1 : bytes.length;
      const length = extent.length || (limit - start);
      let code = 'EXTENT_RANGE';
      if (loc.method > 1 || (loc.method === 0 && loc.reference !== 0)) {
        extent.issue = loc.method > 1 ? 'Unresolved construction method' : 'External data reference';
        code = 'UNRESOLVED_EXTENT';
      } else if (start >= limit || length > limit - start) {
        extent.issue = 'Extent exceeds its data source';
      } else if (!store || start < store.body || start + length - 1 > store.region.end) {
        extent.issue = idat ? 'Extent has no matching idat' : 'Extent falls outside mdat payload';
        code = 'EXTENT_STORAGE';
      } else {
        const payload = region(`${item.type ?? 'Item'} · extent ${i + 1}`, start, start + length - 1, 5, 'payload',
          `Item #${item.id} · ${length} encoded bytes`, `${loc.region.id}-payload-${i}`);
        store.region.children!.push(payload);
        extent.payload = payload;
        payloads.push(payload);
      }
      if (extent.issue) report(code, `Item #${item.id}: ${extent.issue}.`, source.start, source.end);
    }
    if (item.type === 'av01' && !item.protected && payloads.length === loc.count && budget >= 0) {
      try {
        mapObus(bytes, payloads, report, step);
      } catch (error) {
        if (!(error instanceof FieldError)) throw error;
        report(error.code, error.message, loc.region.start, loc.region.end);
      }
    }
  }

  const main = data.primary && items.get(data.primary.id);
  const size = main?.dimensions;
  const summary = [data.brand ?? 'Unknown brand', `${items.size} image item${items.size === 1 ? '' : 's'}`,
    size && `${size.width} × ${size.height} px`].filter(Boolean).join(' · ');
  return {
    formatId: 'avif', formatName: 'AVIF / HEIF Image', summary, regions, diagnostics, data,
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  };
}
