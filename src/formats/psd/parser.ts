import type {
  ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile,
} from '../../core/types';

const modes: Record<number, string> = {
  0: 'Bitmap', 1: 'Grayscale', 2: 'Indexed', 3: 'RGB', 4: 'CMYK',
  7: 'Multichannel', 8: 'Duotone', 9: 'Lab',
};
const codecs = ['Raw', 'RLE (PackBits)', 'ZIP', 'ZIP with prediction'];
const resources: Record<number, string> = {
  0x03ed: 'ResolutionInfo', 0x03ee: 'Alpha channel names', 0x03f0: 'Caption',
  0x0404: 'IPTC metadata', 0x0409: 'Thumbnail (Photoshop 4)',
  0x040a: 'Copyright flag', 0x040c: 'Thumbnail', 0x040f: 'ICC profile', 0x0422: 'EXIF data', 0x0424: 'XMP metadata',
};

interface Header {
  rows: number;
  cols: number;
  channels: number;
  depth: number;
  mode: number;
  modeName: string;
}

interface Layer {
  id: string;
  name: string;
  top: number;
  left: number;
  bottom: number;
  right: number;
  opacity: number;
  visible: boolean;
  channels: { id: number; length: number; lengthAt: number }[];
}

export interface PsdData {
  header?: Header;
  layers: Layer[];
  compression?: string;
}

class ParseIssue extends Error {
  constructor(readonly code: string, message: string, readonly offset: number, readonly size = 1) {
    super(message);
  }
}

// Each cursor shares the original DataView and is bounded by its enclosing PSD block.
class Cursor {
  constructor(readonly view: DataView, public pos: number, readonly limit: number) {}

  take(size: number, label: string, lengthAt = this.pos, fieldSize = 1) {
    if (size > this.limit - this.pos) {
      throw new ParseIssue('PSD_TRUNCATED', `${label} needs ${size} bytes; ${this.limit - this.pos} available.`,
        lengthAt, fieldSize);
    }
    const start = this.pos;
    this.pos += size;
    return start;
  }

  block(size: number, label: string, lengthAt: number) {
    const start = this.take(size, label, lengthAt, 4);
    return new Cursor(this.view, start, start + size);
  }

  u8(label: string) { return this.view.getUint8(this.take(1, label)); }
  u16(label: string) { return this.view.getUint16(this.take(2, label)); }
  i16(label: string) { return this.view.getInt16(this.take(2, label)); }
  u32(label: string) { return this.view.getUint32(this.take(4, label)); }
  i32(label: string) { return this.view.getInt32(this.take(4, label)); }

  text(size: number, label: string) {
    const start = this.take(size, label);
    let result = '';
    for (let i = start; i < this.pos; i++) result += String.fromCharCode(this.view.getUint8(i));
    return result;
  }

  pascal(alignment: number, label: string) {
    const size = this.u8(label);
    const value = this.text(size, label);
    this.take((alignment - (size + 1) % alignment) % alignment, label);
    return value;
  }
}

function field(key: string, value: string | number, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

function region(
  id: string, name: string, start: number, limit: number, colorIndex: ColorIndex,
  category: ByteRegion['category'], summary: string, fields: DecodedField[] = [],
): ByteRegion {
  return { id, name, start, end: limit - 1, colorIndex, category, summary, fields };
}

function add(parent: ByteRegion, child: ByteRegion) {
  (parent.children ??= []).push(child);
}

type Report = (issue: ParseIssue, severity?: FormatDiagnostic['severity']) => void;

function recover(report: Report, read: () => void) {
  try {
    read();
  } catch (error) {
    if (!(error instanceof ParseIssue)) throw error;
    report(error, error.code === 'PSD_INSPECTION_LIMIT' ? 'warning' : 'error');
  }
}

function checkLimit(count: number, limit: number, offset: number) {
  if (count > limit) {
    throw new ParseIssue('PSD_INSPECTION_LIMIT', `Inspection stopped at the ${limit}-record display limit.`, offset);
  }
}

function hasSignature(bytes: Uint8Array) {
  return bytes[0] === 0x38 && bytes[1] === 0x42 && bytes[2] === 0x50 && bytes[3] === 0x53;
}

export function detectPsd(bytes: Uint8Array, _fileName?: string) {
  // PSB shares the signature and uses version 2 with wider length fields.
  return hasSignature(bytes) && bytes.length >= 6 && bytes[4] === 0 && bytes[5] === 1;
}

function readHeader(c: Cursor, parent: ByteRegion, report: Report): Header {
  const fields = parent.fields!;
  const signature = c.text(4, 'Signature');
  fields.push(field('Signature', signature, 0, 4));
  if (signature !== '8BPS') throw new ParseIssue('PSD_SIGNATURE', 'Expected the 8BPS signature.', 0, 4);
  const version = c.u16('Version');
  fields.push(field('Version', version, 4, 2));
  if (version !== 1) throw new ParseIssue('PSD_VERSION', `Expected PSD version 1, found ${version}.`, 4, 2);
  c.take(6, 'Reserved bytes');
  const reserved: string[] = [];
  for (let i = 6; i < 12; i++) {
    const value = c.view.getUint8(i);
    reserved.push(value.toString(16).padStart(2, '0'));
    if (value !== 0) {
      report(new ParseIssue('PSD_RESERVED', 'Reserved header byte must be zero.', i), 'warning');
    }
  }
  fields.push(field('Reserved', reserved.join(' '), 6, 6));
  const channels = c.u16('Channels');
  const rows = c.u32('Rows');
  const cols = c.u32('Columns');
  const depth = c.u16('Bit depth');
  const mode = c.u16('Color mode');
  const modeName = modes[mode] ?? `Unknown (${mode})`;
  fields.push(
    field('Channels', channels, 12, 2), field('Rows', rows, 14, 4), field('Columns', cols, 18, 4),
    field('Bit depth', depth, 22, 2), field('Color mode', `${mode} · ${modeName}`, 24, 2),
  );
  if (channels < 1 || channels > 56) report(new ParseIssue('PSD_CHANNELS', 'Expected 1–56 channels.', 12, 2));
  for (const [size, offset] of [[rows, 14], [cols, 18]]) {
    if (!size || size > 30000) report(new ParseIssue('PSD_DIMENSIONS', 'PSD dimensions must be 1–30,000 pixels.', offset, 4));
  }
  if (![1, 8, 16, 32].includes(depth)) report(new ParseIssue('PSD_DEPTH', `Unknown bit depth ${depth}.`, 22, 2));
  if (!modes[mode]) report(new ParseIssue('PSD_MODE', `Unknown color mode ${mode}.`, 24, 2));
  parent.summary = `${cols} × ${rows} px · ${modeName} · ${depth} bits/channel`;
  return { channels, rows, cols, depth, mode, modeName };
}

function readColor(c: Cursor, parent: ByteRegion, header: Header, report: Report) {
  const size = c.limit - c.pos;
  if (header.mode === 2) {
    parent.summary = 'Indexed palette · 256 entries in red, green and blue planes';
    if (size !== 768) report(new ParseIssue('PSD_PALETTE_SIZE', 'An indexed palette requires 768 bytes.', parent.start, 4));
    if (size >= 768) {
      for (const [i, name] of ['Red', 'Green', 'Blue'].entries()) {
        const at = c.pos + i * 256;
        add(parent, region(`palette-${i}`, name, at, at + 256, 2, 'payload', '256 palette components'));
      }
    }
  } else if (header.mode === 8) {
    parent.summary = `${size} bytes of duotone settings`;
  } else if (size) {
    report(new ParseIssue('PSD_COLOR_DATA', `Unexpected color-mode data for ${header.modeName}.`, parent.start, 4), 'warning');
  } else {
    parent.summary = `Empty for ${header.modeName}`;
  }
}

function readResources(c: Cursor, parent: ByteRegion, report: Report) {
  let count = 0;
  while (c.pos < c.limit) {
    const start = c.pos;
    checkLimit(++count, 2048, start);
    const signature = c.text(4, 'Resource signature');
    if (signature !== '8BIM') throw new ParseIssue('PSD_RESOURCE_SIGNATURE', `Expected 8BIM, found "${signature}".`, start, 4);
    const id = c.u16('Resource ID');
    const name = c.pascal(2, 'Resource name');
    const lengthAt = c.pos;
    const size = c.u32('Resource length');
    const payload = c.block(size, 'Resource payload', lengthAt);
    c.take(size % 2, 'Resource padding');
    const label = resources[id] ?? 'Image resource';
    const hexId = `0x${id.toString(16).toUpperCase().padStart(4, '0')}`;
    const item = region(`res-${start}`, label, start, c.pos, 3, 'metadata',
      `${hexId} · ${size} bytes${name ? ' · ' + name : ''}`, [
        field('Signature', signature, start, 4), field('Resource ID', hexId, start + 4, 2),
        field('Name', name || '(empty)', start + 6, lengthAt - start - 6),
        field('Data length', size, lengthAt, 4),
      ]);
    add(parent, item);
    if (id === 0x03ed) {
      if (size !== 16) {
        report(new ParseIssue('PSD_RESOLUTION_SIZE', 'ResolutionInfo requires 16 bytes.', lengthAt, 4));
      } else {
        for (const axis of ['Horizontal', 'Vertical']) {
          const at = payload.pos;
          const ppi = payload.u32('Resolution') / 65536;
          item.fields!.push(field(`${axis} resolution`, `${ppi} ppi`, at, 4));
          payload.take(4, 'Resolution units');
        }
      }
    }
  }
  parent.summary = `${count} image resource${count === 1 ? '' : 's'}`;
}

function readLayer(c: Cursor, parent: ByteRegion, data: PsdData, report: Report) {
  const start = c.pos;
  const top = c.i32('Top');
  const left = c.i32('Left');
  const bottom = c.i32('Bottom');
  const right = c.i32('Right');
  const count = c.u16('Channel count');
  checkLimit(count, 56, start + 16);
  const channels: Layer['channels'] = [];
  const fields = [
    field('Top', top, start, 4), field('Left', left, start + 4, 4),
    field('Bottom', bottom, start + 8, 4), field('Right', right, start + 12, 4),
    field('Channel count', count, start + 16, 2),
  ];
  for (let i = 0; i < count; i++) {
    const id = c.i16('Channel ID');
    const lengthAt = c.pos;
    const length = c.u32('Channel length');
    channels.push({ id, length, lengthAt });
    fields.push(field(`Channel ${id}`, `${length} bytes`, lengthAt - 2, 6));
  }
  const blendAt = c.pos;
  if (c.text(4, 'Blend signature') !== '8BIM') {
    report(new ParseIssue('PSD_BLEND_SIGNATURE', 'Expected 8BIM in layer record.', blendAt, 4));
  }
  const blend = c.text(4, 'Blend mode');
  const opacity = c.u8('Opacity');
  c.take(1, 'Clipping');
  const visible = !(c.u8('Layer flags') & 2);
  c.take(1, 'Filler');
  const lengthAt = c.pos;
  const extra = c.block(c.u32('Extra data length'), 'Layer extra data', lengthAt);
  fields.push(field('Blend mode', blend, blendAt + 4, 4), field('Opacity', opacity, blendAt + 8, 1),
    field('Visibility', visible ? 'Visible' : 'Hidden', blendAt + 10, 1));
  const id = `layer-${start}`;
  const item = region(id, `Layer ${data.layers.length + 1}`, start, c.pos, 4, 'metadata',
    `${right - left} × ${bottom - top} px · ${blend} · ${Math.round(opacity / 2.55)}% opacity`, fields);
  add(parent, item);
  recover(report, () => {
    for (const label of ['Layer mask', 'Blending ranges']) {
      const at = extra.pos;
      const size = extra.u32(label);
      const content = extra.block(size, label, at);
      fields.push(field(label, `${size} bytes`, at, 4));
      if (label === 'Layer mask' && size) {
        const mask = region(`mask-${at}`, label, at, extra.pos, 5, 'metadata', `${size} bytes`);
        add(item, mask);
        for (const side of ['Top', 'Left', 'Bottom', 'Right']) {
          const offset = content.pos;
          mask.fields!.push(field(side, content.i32(side), offset, 4));
        }
        mask.fields!.push(field('Default color', content.u8('Default color'), at + 20, 1));
        mask.fields!.push(field('Flags', content.u8('Mask flags'), at + 21, 1));
      }
    }
    const nameAt = extra.pos;
    const name = extra.pascal(4, 'Layer name');
    if (name) item.name = name;
    fields.push(field('Layer name', name || '(empty)', nameAt, extra.pos - nameAt));
  });
  data.layers.push({ id, name: item.name, top, left, bottom, right, channels, opacity, visible });
}

function compression(c: Cursor, item: ByteRegion, report: Report) {
  const at = c.pos;
  const code = c.u16('Compression');
  const name = codecs[code] ?? `Unknown (${code})`;
  item.fields!.push(field('Compression', name, at, 2));
  item.summary = `${name} · ${c.limit - c.pos} bytes`;
  if (!codecs[code]) report(new ParseIssue('PSD_COMPRESSION', `Unknown compression method ${code}.`, at, 2));
  return code;
}

function readLayerInfo(info: Cursor, parent: ByteRegion, data: PsdData, report: Report) {
  const countAt = info.pos;
  const signed = info.i16('Layer count');
  const count = Math.abs(signed);
  parent.summary = `${count} layers${signed < 0 ? ' · merged transparency' : ''}`;
  parent.fields!.push(field('Layer count', signed, countAt, 2));
  checkLimit(count, 2048, countAt);
  const first = data.layers.length;
  let channelCount = 0;
  for (let i = 0; i < count; i++) {
    readLayer(info, parent, data, report);
    channelCount += data.layers[first + i].channels.length;
    checkLimit(channelCount, 8192, countAt);
  }
  for (const layer of data.layers.slice(first)) {
    for (const channel of layer.channels) {
      const start = info.pos;
      const stream = info.block(channel.length, 'Layer channel data', channel.lengthAt);
      if (channel.length < 2) {
        report(new ParseIssue('PSD_CHANNEL_SIZE', 'Channel data needs a compression word.', channel.lengthAt, 4));
        continue;
      }
      const item = region(`${layer.id}-ch-${start}`, `${layer.name} · channel ${channel.id}`,
        start, info.pos, 5, 'payload', '');
      add(parent, item);
      compression(stream, item, report);
    }
  }
}

function readLayers(c: Cursor, parent: ByteRegion, data: PsdData, report: Report) {
  if (c.pos === c.limit) {
    parent.summary = 'No layer or mask records';
    return;
  }
  const at = c.pos;
  const info = c.block(c.u32('Layer info length'), 'Layer info', at);
  if (info.pos < info.limit) {
    recover(report, () => {
      readLayerInfo(info, parent, data, report);
    });
  }
  if (c.pos < c.limit) {
    const start = c.pos;
    const size = c.u32('Global mask length');
    const mask = c.block(size, 'Global layer mask', start);
    const item = region('global-mask', 'Global layer mask', start, c.pos, 5, 'metadata',
      size ? `${size} bytes` : 'Empty', [field('Length', size, start, 4)]);
    add(parent, item);
    if (size) {
      item.fields!.push(field('Color space', mask.u16('Color space'), start + 4, 2));
      mask.take(8, 'Color components');
      item.fields!.push(field('Opacity', mask.u16('Global mask opacity'), start + 14, 2));
      item.fields!.push(field('Kind', mask.u8('Global mask kind'), start + 16, 1));
    }
    // Global tagged blocks are padded to four bytes. Higher-depth documents
    // commonly store their actual layer records in Lr16 or Lr32.
    let tags = 0;
    while (c.pos < c.limit) {
      const at = c.pos;
      checkLimit(++tags, 2048, at);
      const signature = c.text(4, 'Additional layer signature');
      if (signature !== '8BIM' && signature !== '8B64') {
        throw new ParseIssue('PSD_LAYER_TAG', 'Invalid additional layer signature.', at, 4);
      }
      const key = c.text(4, 'Layer info key');
      const length = c.u32('Tagged block length');
      const tag = c.block(length, key, at + 8);
      c.take((4 - length % 4) % 4, 'Tagged block padding');
      const block = region(`tag-${at}`, key, at, c.pos, 4, 'metadata', `${length} bytes of additional layer data`);
      add(parent, block);
      const depth = data.header!.depth;
      if (!data.layers.length && (key === 'Layr' || (key === 'Lr16' && depth === 16) || (key === 'Lr32' && depth === 32))) {
        recover(report, () => readLayerInfo(tag, block, data, report));
      }
    }
  }
}

function readImage(c: Cursor, parent: ByteRegion, header: Header, data: PsdData, report: Report) {
  const code = compression(c, parent, report);
  data.compression = codecs[code] ?? `Unknown (${code})`;
  let expected: number;
  if (code === 0) {
    expected = Math.ceil(header.cols * header.depth / 8) * header.rows * header.channels;
  } else if (code === 1) {
    const start = c.pos;
    const rows = header.rows * header.channels;
    const table = c.block(rows * 2, 'RLE row lengths', start);
    if (rows) add(parent, region('rle-lengths', 'RLE row lengths', start, c.pos, 7, 'index', `${rows} scan lines`));
    // Valid PSDs have at most 30,000 rows and 56 channels.
    if (header.rows > 30000 || header.channels > 56) return;
    expected = 0;
    while (table.pos < table.limit) expected += table.u16('Packed length');
  } else {
    if (c.pos === c.limit && codecs[code]) report(new ParseIssue('PSD_IMAGE_SIZE', 'Missing ZIP stream.', parent.start, 2));
    return;
  }
  const available = c.limit - c.pos;
  const size = Math.min(expected, available);
  if (size) add(parent, region('pixels', 'Composite pixels', c.pos, c.pos + size, 6, 'payload',
    `${header.channels} planes · ${size} bytes`));
  if (available < expected) {
    report(new ParseIssue('PSD_IMAGE_SIZE', `Composite needs ${expected} bytes; found ${available}.`, Math.max(parent.start, c.limit - 1)));
  } else if (available > expected) {
    const start = c.pos + expected;
    add(parent, region('trailing', 'Trailing bytes', start, c.limit, 8, 'trailer', `${available - expected} extra bytes`));
    report(new ParseIssue('PSD_TRAILING', 'Extra data follows the composite pixels.', start, available - expected), 'warning');
  }
}

export function parsePsd(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: PsdData = { layers: [] };
  const c = new Cursor(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), 0, bytes.length);
  const report: Report = (issue, severity = 'error') => {
    const start = Math.min(issue.offset, bytes.length - 1);
    const range = bytes.length ? { start, end: Math.min(start + issue.size - 1, bytes.length - 1) } : {};
    diagnostics.push({ code: issue.code, message: issue.message, severity, ...range });
  };

  recover(report, () => {
    const item = region('header', 'File header', 0, Math.min(26, bytes.length), 1, 'header', '26-byte PSD header');
    if (bytes.length) regions.push(item);
    const header = readHeader(c, item, report);
    data.header = header;
    const sections = [
      { id: 'color', name: 'Color mode data', color: 2, read: (r: Cursor, p: ByteRegion) => readColor(r, p, header, report) },
      { id: 'resources', name: 'Image resources', color: 3, read: (r: Cursor, p: ByteRegion) => readResources(r, p, report) },
      { id: 'layers', name: 'Layer and mask information', color: 4, read: (r: Cursor, p: ByteRegion) => readLayers(r, p, data, report) },
    ] as const;
    for (const section of sections) {
      const start = c.pos;
      const item = region(section.id, section.name, start, c.limit, section.color, 'metadata', section.name);
      if (start < c.limit) regions.push(item);
      const size = c.u32(section.name + ' length');
      item.fields!.push(field('Section length', size, start, 4));
      item.summary = `${size} declared bytes`;
      const payload = c.block(size, section.name, start);
      item.end = c.pos - 1;
      recover(report, () => section.read(payload, item));
    }
    const image = region('image', 'Image data', c.pos, c.limit, 6, 'payload', 'Merged composite');
    if (c.pos < c.limit) regions.push(image);
    readImage(c, image, header, data, report);
  });

  return {
    formatId: 'psd',
    formatName: 'Adobe Photoshop PSD',
    summary: data.header
      ? [regions[0].summary, data.compression].filter(Boolean).join(' · ')
      : 'Incomplete or unsupported PSD header',
    regions, diagnostics, data,
    bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
