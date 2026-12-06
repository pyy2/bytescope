import type { ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hex2 } from '../../core/rangeIndex';

type Kind = 'integer' | 'float' | 'literal' | 'string' | 'binary' | 'array' | 'map' | 'ext' | 'reserved';

interface Encoding {
  name: string;
  kind: Kind;
  // A fixed payload size or container count, or the width of its length prefix.
  size?: number;
  prefix?: number;
}

const colors: Record<Kind, ColorIndex> = {
  map: 1, array: 2, string: 3, integer: 4, float: 4,
  binary: 5, ext: 6, literal: 7, reserved: 8,
};

// Tags C0 through DF, in wire order. The other ranges encode data in the tag.
const explicit: Encoding[] = [
  { name: 'nil', kind: 'literal' },
  { name: 'reserved', kind: 'reserved' },
  { name: 'false', kind: 'literal' },
  { name: 'true', kind: 'literal' },
  ...[1, 2, 4].map(prefix => ({ name: 'bin' + prefix * 8, kind: 'binary' as const, prefix })),
  ...[1, 2, 4].map(prefix => ({ name: 'ext' + prefix * 8, kind: 'ext' as const, prefix })),
  ...[4, 8].map(size => ({ name: 'float' + size * 8, kind: 'float' as const, size })),
  ...[1, 2, 4, 8].map(size => ({ name: 'uint' + size * 8, kind: 'integer' as const, size })),
  ...[1, 2, 4, 8].map(size => ({ name: 'int' + size * 8, kind: 'integer' as const, size })),
  ...[1, 2, 4, 8, 16].map(size => ({ name: 'fixext' + size, kind: 'ext' as const, size })),
  ...[1, 2, 4].map(prefix => ({ name: 'str' + prefix * 8, kind: 'string' as const, prefix })),
  ...[2, 4].map(prefix => ({ name: 'array' + prefix * 8, kind: 'array' as const, prefix })),
  ...[2, 4].map(prefix => ({ name: 'map' + prefix * 8, kind: 'map' as const, prefix })),
];

function encoding(tag: number): Encoding {
  if (tag < 0x80 || tag >= 0xe0) return { name: 'fixint', kind: 'integer' };
  if (tag < 0x90) return { name: 'fixmap', kind: 'map', size: tag & 15 };
  if (tag < 0xa0) return { name: 'fixarray', kind: 'array', size: tag & 15 };
  if (tag < 0xc0) return { name: 'fixstr', kind: 'string', size: tag & 31 };
  return explicit[tag - 0xc0];
}

function numericValue(tag: number, view: DataView, offset: number): string {
  switch (tag) {
    case 0xca: return String(view.getFloat32(offset));
    case 0xcb: return String(view.getFloat64(offset));
    case 0xcc: return String(view.getUint8(offset));
    case 0xcd: return String(view.getUint16(offset));
    case 0xce: return String(view.getUint32(offset));
    case 0xcf: return String(view.getBigUint64(offset));
    case 0xd0: return String(view.getInt8(offset));
    case 0xd1: return String(view.getInt16(offset));
    case 0xd2: return String(view.getInt32(offset));
    case 0xd3: return String(view.getBigInt64(offset));
    default: return String(tag >= 0xe0 ? tag - 256 : tag);
  }
}

const maxDepth = 64;
const maxNodes = 8192;
const textDecoder = new TextDecoder('utf-8', { ignoreBOM: true });

export function parseMsgpack(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  let cursor = 0;
  let nodes = 0;
  let stopped = false;

  function fail(code: string, message: string, start: number, end: number) {
    diagnostics.push({ severity: 'error', code, message, start, end });
    stopped = true;
  }

  function read(role: string, depth: number): ByteRegion {
    const start = cursor;
    const tag = bytes[cursor++];
    const { name, kind, prefix, size = 0 } = encoding(tag);
    const fields: DecodedField[] = [
      { key: 'Type tag', value: '0x' + hex2(tag) + ' · ' + name, offset: start, length: 1 },
    ];
    const region: ByteRegion = {
      id: 'msgpack-' + start,
      name: role + ' · ' + name,
      start,
      end: start,
      category: kind === 'map' || kind === 'array' ? 'index' : 'payload',
      colorIndex: colors[kind],
      summary: name,
      fields,
    };
    nodes++;

    // Keep the partially decoded region even when a prefix or payload ends early.
    function available(length: number, part: string) {
      const remaining = bytes.length - cursor;
      if (length <= remaining) return true;
      fail('TRUNCATED', name + ' needs ' + length + ' bytes for ' + part + ', found ' + remaining + '.', start, bytes.length - 1);
      cursor = bytes.length;
      region.end = cursor - 1;
      region.summary = 'Incomplete ' + part;
      return false;
    }

    let length = size;
    if (prefix) {
      if (!available(prefix, 'length prefix')) return region;
      length = prefix === 1 ? bytes[cursor] : prefix === 2 ? view.getUint16(cursor) : view.getUint32(cursor);
      fields.push({ key: 'Declared length', value: String(length), offset: cursor, length: prefix });
      if (prefix > 1 && length < (prefix === 4 ? 65536 : 256) &&
          (kind === 'binary' || kind === 'ext' || kind === 'string')) {
        diagnostics.push({
          severity: 'warning', code: 'WIDE_LENGTH',
          message: name + ' uses ' + prefix + ' length bytes for a ' + length + '-byte payload.',
          start, end: cursor + prefix - 1,
        });
      }
      cursor += prefix;
    }

    if (kind === 'map' || kind === 'array') {
      const unit = kind === 'map' ? 'pair' : 'item';
      region.summary = length + ' ' + unit + (length === 1 ? '' : 's');
      region.children = [];
      const slots = kind === 'map' ? length * 2 : length;
      for (let i = 0; i < slots && !stopped; i++) {
        if (cursor === bytes.length) {
          fail('MISSING_MEMBER', name + ' ended after ' + i + ' of ' + slots + ' members.', start, cursor - 1);
          break;
        }
        if (nodes >= maxNodes || depth >= maxDepth) {
          fail('INSPECTION_LIMIT', 'Further members exceed the node or nesting limit.', cursor, cursor);
          break;
        }
        const label = kind === 'array' ? 'Item ' + i : (i % 2 === 0 ? 'Key ' : 'Value ') + Math.floor(i / 2);
        region.children.push(read(label, depth + 1));
      }
    } else if (kind === 'reserved') {
      fail('RESERVED_TAG', '0xC1 is reserved and cannot encode a value.', start, start);
    } else if (kind !== 'literal') {
      let extType: number | undefined;
      if (kind === 'ext') {
        if (!available(1, 'extension type')) return region;
        extType = view.getInt8(cursor);
        fields.push({ key: 'Extension type', value: String(extType), offset: cursor++, length: 1 });
      }
      if (!available(length, 'payload')) return region;
      if (kind === 'integer' || kind === 'float') {
        region.summary = numericValue(tag, view, cursor);
      } else if (kind === 'string') {
        // Streaming avoids a replacement character when a preview ends inside a code point.
        const clipped = length > 192;
        const preview = bytes.subarray(cursor, cursor + Math.min(192, length));
        const decoder = clipped ? new TextDecoder('utf-8', { ignoreBOM: true }) : textDecoder;
        region.summary = JSON.stringify(decoder.decode(preview, { stream: clipped })) + (clipped ? '…' : '');
      } else {
        const preview = Array.from(bytes.subarray(cursor, cursor + Math.min(12, length)), hex2).join(' ');
        const label = extType === undefined ? '' : 'type ' + extType + ' · ';
        region.summary = label + length + ' B' + (preview ? ' · ' + preview : '') + (length > 12 ? ' …' : '');
      }
      if (length > 0 || kind === 'integer') {
        fields.push({ key: 'Value', value: region.summary, offset: length ? cursor : start, length: length || 1 });
      }
      cursor += length;
    }
    region.end = cursor - 1;
    return region;
  }

  if (bytes.length === 0) {
    diagnostics.push({ severity: 'error', code: 'EMPTY', message: 'Expected a MessagePack type tag.' });
  } else {
    regions.push(read('Root', 0));
  }
  if (cursor < bytes.length) {
    if (!stopped) {
      diagnostics.push({
        severity: 'warning', code: 'TRAILING_BYTES', message: 'Additional bytes follow the root value.',
        start: cursor, end: bytes.length - 1,
      });
    }
    regions.push({
      id: 'msgpack-remainder', name: stopped ? 'Uninspected bytes' : 'Trailing bytes',
      start: cursor, end: bytes.length - 1, category: 'trailer', colorIndex: 8,
      summary: (bytes.length - cursor) + ' bytes',
    });
  }

  return {
    formatId: 'msgpack',
    formatName: 'MessagePack',
    summary: regions.length ? regions[0].name + ' · ' + regions[0].summary : 'Empty MessagePack input',
    regions,
    diagnostics,
    bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}

const foreignHeaders = [
  [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10],
  Array.from(new TextEncoder().encode('SQLite format 3\0')),
  [0, 0x61, 0x73, 0x6d], [0x25, 0x50, 0x44, 0x46, 0x2d],
  [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8], [0x7f, 0x45, 0x4c, 0x46],
];

export function detectMsgpack(bytes: Uint8Array, fileName?: string): boolean {
  if (!bytes.length || foreignHeaders.some(header => header.every((v, i) => bytes[i] === v))) return false;
  const named = /\.(msgpack|mp)$/i.test(fileName ?? '');
  const { kind } = encoding(bytes[0]);
  // Scalar tags and empty containers offer little evidence without a filename.
  if (!named && (bytes.length < 2 || (kind !== 'map' && kind !== 'array'))) return false;
  const parsed = parseMsgpack(bytes);
  return (named || Boolean(parsed.regions[0]?.children?.length)) &&
    parsed.diagnostics.every(d => d.code === 'WIDE_LENGTH');
}
