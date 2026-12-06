import { hexOffset } from '../../core/rangeIndex';
import type { ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';

interface Tag {
  code: number;
  type: number;
  count: number;
  entry: ByteRegion;
  valueAt: number;
  storage?: ByteRegion;
  readable: boolean;
  preview: string;
}

interface Directory {
  region: ByteRegion;
  tags: Tag[];
  strips: ByteRegion[];
}

interface Link {
  source: ByteRegion;
  at: number;
  label: string;
  target: number;
  owner?: Directory;
}

export interface TiffData {
  order?: 'II' | 'MM';
  directories: Directory[];
  links: Link[];
}

const names: Record<number, string> = {
  256: 'ImageWidth', 257: 'ImageLength', 258: 'BitsPerSample', 259: 'Compression',
  262: 'PhotometricInterpretation', 270: 'ImageDescription', 271: 'Make', 272: 'Model',
  273: 'StripOffsets', 274: 'Orientation', 277: 'SamplesPerPixel', 278: 'RowsPerStrip',
  279: 'StripByteCounts', 282: 'XResolution', 283: 'YResolution', 284: 'PlanarConfiguration',
  296: 'ResolutionUnit', 305: 'Software', 306: 'DateTime', 330: 'SubIFDs',
  34665: 'ExifIFD', 34853: 'GPSInfoIFD', 36864: 'ExifVersion', 36867: 'DateTimeOriginal',
  40965: 'InteroperabilityIFD',
};

const typeNames = ['Unknown', 'BYTE', 'ASCII', 'SHORT', 'LONG', 'RATIONAL', 'SBYTE',
  'UNDEFINED', 'SSHORT', 'SLONG', 'SRATIONAL', 'FLOAT', 'DOUBLE', 'IFD'];
const widths = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4];

export function detectTiff(bytes: Uint8Array, _fileName?: string): boolean {
  return (bytes[0] === 0x49 && bytes[1] === 0x49 && bytes[2] === 42 && bytes[3] === 0)
    || (bytes[0] === 0x4d && bytes[1] === 0x4d && bytes[2] === 0 && bytes[3] === 42);
}

export function parseTiff(bytes: Uint8Array): ParsedFile {
  const data: TiffData = { directories: [], links: [] };
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const result: ParsedFile = {
    formatId: 'tiff', formatName: 'TIFF Image', summary: 'Incomplete TIFF image.',
    regions, diagnostics, bloat: [], data,
  };
  const size = bytes.length;
  function warn(code: string, message: string, start: number, end: number) {
    diagnostics.push({ severity: 'warning', code, message,
      ...(size ? { start, end: Math.min(size - 1, end) } : {}) });
  }

  const header: ByteRegion = {
    id: 'header', name: 'TIFF header', category: 'header', colorIndex: 1,
    start: 0, end: Math.min(7, size - 1), summary: 'Byte order, version and first directory offset.',
  };
  if (size) regions.push(header);
  if (size < 4 || !detectTiff(bytes)) {
    warn(size < 4 ? 'SHORT_HEADER' : 'BAD_MAGIC', 'Expected an II or MM classic TIFF signature.', 0, 3);
    return result;
  }
  const le = bytes[0] === 0x49;
  data.order = le ? 'II' : 'MM';
  header.fields = [
    { key: 'Byte order', value: le ? 'II · little-endian' : 'MM · big-endian', offset: 0, length: 2 },
    { key: 'Version', value: '42', offset: 2, length: 2 },
  ];
  if (size < 8) {
    warn('SHORT_HEADER', 'Incomplete first directory offset.', Math.min(4, size - 1), 7);
    return result;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const u16 = (p: number) => view.getUint16(p, le);
  const u32 = (p: number) => view.getUint32(p, le);
  function scalar(type: number, p: number): number | string {
    switch (type) {
      case 3: return u16(p);
      case 4: case 13: return u32(p);
      case 5: return `${u32(p)}/${u32(p + 4)}`;
      case 6: return view.getInt8(p);
      case 8: return view.getInt16(p, le);
      case 9: return view.getInt32(p, le);
      case 10: return `${view.getInt32(p, le)}/${view.getInt32(p + 4, le)}`;
      case 11: return view.getFloat32(p, le);
      case 12: return view.getFloat64(p, le);
      default: return bytes[p];
    }
  }

  function readTag(at: number, owner: Directory): Tag {
    const code = u16(at);
    const type = u16(at + 2);
    const count = u32(at + 4);
    const width = widths[type] ?? 0;
    const length = width * count;
    const external = length > 4;
    const valueAt = external ? u32(at + 8) : at + 8;
    const name = names[code] ?? `Tag ${hexOffset(code)}`;
    const entry: ByteRegion = {
      id: owner.region.id + '-tag-' + at, name, start: at, end: at + 11,
      category: 'metadata', colorIndex: 3, summary: `${typeNames[type] ?? type} × ${count}`,
      fields: [
        { key: 'Tag', value: hexOffset(code), offset: at, length: 2 },
        { key: 'Type', value: typeNames[type] ?? String(type), offset: at + 2, length: 2 },
        { key: 'Count', value: String(count), offset: at + 4, length: 4 },
      ],
    };
    owner.region.children!.push(entry);
    const readable = width > 0 && count > 0 && (!external || valueAt >= 8) && valueAt + length <= size;
    const tag: Tag = { entry, code, type, count, valueAt, readable, preview: 'Unavailable' };
    if (external) entry.fields!.push({ key: 'Value offset', value: hexOffset(valueAt), offset: at + 8, length: 4 });
    if (!width) warn('UNKNOWN_TYPE', `Unknown field type ${type}.`, at + 2, at + 3);
    else if (!count) warn('EMPTY_TAG', `${name} declares zero values.`, at + 4, at + 7);
    else if (!readable) warn('VALUE_RANGE', `${name} points outside the file data.`, at + 8, at + 11);
    else {
      if (type === 2) {
        let text = '';
        for (let i = 0; i < Math.min(count, 96) && bytes[valueAt + i]; i++) {
          text += String.fromCharCode(bytes[valueAt + i]);
        }
        tag.preview = text + (count > 96 && text.length === 96 ? '…' : '');
      } else {
        const values = Array.from({ length: Math.min(count, 8) }, (_, i) => scalar(type, valueAt + i * width));
        tag.preview = values.join(', ') + (count > 8 ? ', …' : '');
      }
      if (external) {
        tag.storage = {
          id: entry.id + '-value', name: name + ' values', category: 'metadata', colorIndex: 4,
          start: valueAt, end: valueAt + length - 1, summary: tag.preview,
        };
        regions.push(tag.storage);
      }
      entry.fields!.push({ key: 'Value', value: tag.preview, offset: valueAt, length });
    }
    return tag;
  }

  // Bound expansion even when directories share the same large external arrays.
  let entriesLeft = 4096;
  let stripsLeft = 4096;
  const visited = new Map<number, Directory>();
  const visiting = new Set<number>();

  function mapStrips(owner: Directory) {
    const offsets = owner.tags.find(tag => tag.code === 273);
    const counts = owner.tags.find(tag => tag.code === 279);
    if (!offsets && !counts) return;
    const source = (offsets ?? counts)!.entry;
    if (!offsets || !counts || offsets.count !== counts.count) {
      warn('STRIP_TABLES', 'Strip offsets and byte counts must form matching pairs.', source.start, source.end);
    }
    if (!offsets?.readable || !counts?.readable) return;
    for (const tag of [offsets, counts]) {
      if (tag.type !== 3 && tag.type !== 4) {
        warn('STRIP_TYPE', 'Strip tables require SHORT or LONG values.', tag.entry.start + 2, tag.entry.start + 3);
        return;
      }
    }
    const total = Math.min(offsets.count, counts.count);
    const limit = Math.min(total, stripsLeft);
    stripsLeft -= limit;
    if (limit < total) warn('STRIP_LIMIT', 'Strip inspection limit reached.', source.start, source.end);
    for (let i = 0; i < limit; i++) {
      const at = offsets.valueAt + i * widths[offsets.type];
      const countAt = counts.valueAt + i * widths[counts.type];
      const start = offsets.type === 3 ? u16(at) : u32(at);
      const length = counts.type === 3 ? u16(countAt) : u32(countAt);
      if (start < 8 || start >= size) {
        warn('STRIP_OFFSET', `Strip ${i + 1} points to ${hexOffset(start)}.`, at, at + widths[offsets.type] - 1);
        continue;
      }
      if (!length || start + length > size) {
        warn('STRIP_LENGTH', `Strip ${i + 1} has invalid length ${length}.`, countAt, countAt + widths[counts.type] - 1);
        if (!length) continue;
      }
      const strip: ByteRegion = {
        id: owner.region.id + '-strip-' + i, name: `Strip ${i + 1}`, category: 'payload', colorIndex: 5,
        start, end: Math.min(size, start + length) - 1, summary: `${length} encoded bytes.`,
        fields: [
          { key: 'Offset', value: hexOffset(start), offset: at, length: widths[offsets.type] },
          { key: 'Byte count', value: String(length), offset: countAt, length: widths[counts.type] },
        ],
      };
      owner.strips.push(strip);
      regions.push(strip);
    }
  }

  function follow(link: Link) {
    data.links.push(link);
    const { target, at } = link;
    if (!target && link.label === 'Next IFD') return;
    if (target < 8 || target + 2 > size) {
      warn('IFD_OFFSET', `${link.label} offset ${hexOffset(target)} is invalid.`, at, at + 3);
      return;
    }
    if (visiting.has(target)) warn('IFD_CYCLE', 'Directory pointer loops back to an ancestor.', at, at + 3);
    if (visited.has(target)) return;
    if (visited.size >= 128) {
      warn('IFD_LIMIT', 'Directory inspection limit reached.', at, at + 3);
      return;
    }
    const count = u16(target);
    const nextAt = target + 2 + count * 12;
    const region: ByteRegion = {
      id: 'ifd-' + target, name: link.label === 'Next IFD' ? 'Image IFD' : link.label,
      category: 'index', colorIndex: 2, start: target, end: Math.min(nextAt + 4, size) - 1,
      summary: `${count} directory entries.`, children: [],
      fields: [{ key: 'Entries', value: String(count), offset: target, length: 2 }],
    };
    const owner: Directory = { region, tags: [], strips: [] };
    visited.set(target, owner);
    visiting.add(target);
    regions.push(region);
    data.directories.push(owner);
    const available = Math.min(count, Math.floor((size - target - 2) / 12));
    const limit = Math.min(available, entriesLeft);
    entriesLeft -= limit;
    if (limit < available) warn('TAG_LIMIT', 'Tag inspection limit reached.', target, target + 1);
    if (nextAt + 4 > size) warn('SHORT_IFD', 'Directory entries or next pointer are incomplete.', target, target + 1);
    for (let i = 0; i < limit; i++) owner.tags.push(readTag(target + 2 + i * 12, owner));
    mapStrips(owner);
    for (const tag of owner.tags) {
      if (!tag.readable || ![330, 34665, 34853, 40965].includes(tag.code)) continue;
      if ((tag.type !== 4 && tag.type !== 13) || (tag.code !== 330 && tag.count !== 1)) {
        warn('IFD_TYPE', 'Invalid directory pointer type or count.', tag.entry.start + 2, tag.entry.start + 7);
        continue;
      }
      for (let i = 0; i < tag.count; i++) {
        if (data.links.length >= 4096) {
          warn('LINK_LIMIT', 'Directory link inspection limit reached.', tag.entry.start, tag.entry.end);
          break;
        }
        const at = tag.valueAt + i * 4;
        follow({ owner, label: tag.entry.name, source: tag.storage ?? tag.entry, at, target: u32(at) });
      }
    }
    if (nextAt + 4 <= size) {
      const next = u32(nextAt);
      region.fields!.push({ key: 'Next IFD', value: hexOffset(next), offset: nextAt, length: 4 });
      follow({ owner, label: 'Next IFD', source: region, at: nextAt, target: next });
    }
    visiting.delete(target);
  }

  header.fields.push({ key: 'First IFD', value: hexOffset(u32(4)), offset: 4, length: 4 });
  follow({ label: 'First IFD', source: header, at: 4, target: u32(4) });
  const strips = data.directories.reduce((sum, directory) => sum + directory.strips.length, 0);
  result.summary = `${le ? 'Little' : 'Big'}-endian TIFF · ${visited.size} directories · ${strips} image strips`;
  // Count shared value blocks only once in the byte budget.
  let accountedUntil = 0;
  regions.sort((a, b) => a.start - b.start);
  for (const region of regions) {
    const length = region.end + 1 - Math.max(accountedUntil, region.start);
    if (length <= 0) continue;
    result.bloat.push({ label: region.name, bytes: length, colorIndex: region.colorIndex, regionId: region.id });
    accountedUntil = region.end + 1;
  }
  return result;
}
