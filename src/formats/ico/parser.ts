import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

interface ImageHeader {
  encoding: 'PNG' | 'BMP (DIB)' | 'Unknown';
  width?: number;
  height?: number;
  fields: DecodedField[];
  problem?: string;
}

export interface IconEntry {
  index: number;
  record: ByteRegion;
  payload?: ByteRegion;
  width: number;
  height: number;
  size: number;
  offset: number;
  image: ImageHeader;
}

export interface IconData {
  entries: IconEntry[];
  cursor: boolean;
}

const pngSignature = [137, 80, 78, 71, 13, 10, 26, 10];

function field(key: string, value: number | string, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

export function detectIco(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[0] === 0 && bytes[1] === 0 && (bytes[2] === 1 || bytes[2] === 2) && bytes[3] === 0;
}

function inspectImage(bytes: Uint8Array, view: DataView, start: number, length: number): ImageHeader {
  if (length >= 8 && pngSignature.every((value, i) => bytes[start + i] === value)) {
    if (length < 33 || view.getUint32(start + 8) !== 13 || view.getUint32(start + 12) !== 0x49484452) {
      return { encoding: 'PNG', fields: [], problem: 'PNG has an incomplete or invalid IHDR chunk.' };
    }
    const width = view.getUint32(start + 16);
    const height = view.getUint32(start + 20);
    return {
      encoding: 'PNG', width, height,
      fields: [
        field('Width', width, start + 16, 4),
        field('Height', height, start + 20, 4),
        field('Bits per sample', bytes[start + 24], start + 24, 1),
        field('Color type', bytes[start + 25], start + 25, 1),
      ],
    };
  }

  const headerSize = length >= 4 ? view.getUint32(start, true) : 0;
  if ([12, 40, 52, 56, 108, 124].includes(headerSize)) {
    if (headerSize > length) {
      return { encoding: 'BMP (DIB)', fields: [], problem: 'Bitmap header extends beyond the image resource.' };
    }
    const core = headerSize === 12;
    const width = core ? view.getUint16(start + 4, true) : view.getInt32(start + 4, true);
    const storedHeight = core ? view.getUint16(start + 6, true) : view.getInt32(start + 8, true);
    const depthOffset = start + (core ? 10 : 14);
    return {
      encoding: 'BMP (DIB)', width, height: Math.abs(storedHeight) / 2,
      fields: [
        field('Header size', headerSize, start, 4),
        field('Width', width, start + 4, core ? 2 : 4),
        field('Height including mask', storedHeight, start + (core ? 6 : 8), core ? 2 : 4),
        field('Bits per pixel', view.getUint16(depthOffset, true), depthOffset, 2),
      ],
    };
  }
  return { encoding: 'Unknown', fields: [], problem: 'Image has no recognized PNG or bitmap header.' };
}

export function parseIco(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const entries: IconEntry[] = [];
  const cursor = bytes[2] === 2;
  const result: ParsedFile = {
    formatId: 'ico', formatName: 'Windows ICO', summary: 'Incomplete icon directory.',
    regions, diagnostics, bloat: [], data: { entries, cursor } satisfies IconData,
  };
  const header: ByteRegion = {
    id: 'icondir', name: 'ICONDIR', start: 0, end: Math.min(5, bytes.length - 1),
    colorIndex: 1, category: 'header', summary: 'Container type and directory entry count.',
  };
  if (bytes.length) regions.push(header);
  if (bytes.length < 6) {
    diagnostics.push({
      code: 'SHORT_HEADER', severity: 'error', message: 'ICONDIR requires six bytes.',
      ...(bytes.length ? { start: 0, end: header.end } : {}),
    });
    return result;
  }
  const count = view.getUint16(4, true);
  header.fields = [
    field('Reserved', view.getUint16(0, true), 0, 2),
    field('Type', view.getUint16(2, true), 2, 2),
    field('Images', count, 4, 2),
  ];
  if (!detectIco(bytes)) {
    diagnostics.push({ code: 'BAD_HEADER', severity: 'error', message: 'Invalid icon or cursor signature.', start: 0, end: 3 });
    result.summary = 'Invalid Windows icon directory.';
    return result;
  }
  if (!count) {
    diagnostics.push({ code: 'EMPTY_DIRECTORY', severity: 'error', message: 'Directory declares zero images.', start: 4, end: 5 });
  }
  const tableEnd = 6 + 16 * count;
  if (tableEnd > bytes.length) {
    diagnostics.push({ code: 'SHORT_TABLE', severity: 'error', message: `File ends before all ${count} directory entries.`, start: 4, end: 5 });
  }
  for (let index = 0, pos = 6; index < count && pos < bytes.length; index++, pos += 16) {
    const record: ByteRegion = {
      id: `entry-${index}`, name: `ICONDIRENTRY ${index + 1}`, colorIndex: 3, category: 'index',
      start: pos, end: Math.min(pos + 15, bytes.length - 1), summary: 'Incomplete directory entry.',
    };
    regions.push(record);
    if (pos + 16 > bytes.length) break;

    const width = bytes[pos] || 256;
    const height = bytes[pos + 1] || 256;
    const first = view.getUint16(pos + 4, true);
    const second = view.getUint16(pos + 6, true);
    const size = view.getUint32(pos + 8, true);
    const offset = view.getUint32(pos + 12, true);
    record.fields = [
      field('Width', width, pos, 1),
      field('Height', height, pos + 1, 1),
      field('Palette colors', bytes[pos + 2], pos + 2, 1),
      field('Reserved', bytes[pos + 3], pos + 3, 1),
      field(cursor ? 'Hotspot X' : 'Planes', first, pos + 4, 2),
      field(cursor ? 'Hotspot Y' : 'Bits per pixel', second, pos + 6, 2),
      field('Resource size', size, pos + 8, 4),
      field('Resource offset', offset, pos + 12, 4),
    ];
    record.summary = `${width} × ${height} · ${size} bytes at 0x${offset.toString(16)}`;
    const entry: IconEntry = { index, record, width, height, size, offset, image: { encoding: 'Unknown', fields: [] } };
    entries.push(entry);
    if (bytes[pos + 3]) {
      diagnostics.push({ code: 'RESERVED_BYTE', severity: 'warning', message: 'Entry reserved byte must be zero.', start: pos + 3, end: pos + 3 });
    }
    if (cursor && (first >= width || second >= height)) {
      diagnostics.push({ code: 'INVALID_HOTSPOT', severity: 'warning', message: 'Cursor hotspot falls outside the image.', start: pos + 4, end: pos + 7 });
    }
    if (offset < tableEnd || offset >= bytes.length) {
      diagnostics.push({ code: 'INVALID_OFFSET', severity: 'error', message: 'Resource offset points inside the directory or outside the file.', start: pos + 12, end: pos + 15 });
      continue;
    }
    const available = Math.min(size, bytes.length - offset);
    if (available < size || !size) {
      diagnostics.push({ code: 'INVALID_SIZE', severity: 'error', message: 'Resource size is zero or extends past the file.', start: pos + 8, end: pos + 11 });
    }
    if (!available) continue;
    const image = inspectImage(bytes, view, offset, available);
    entry.image = image;
    entry.payload = {
      id: `image-${index}`, name: `${image.encoding} image ${index + 1}`, start: offset, end: offset + available - 1,
      colorIndex: image.encoding === 'PNG' ? 5 : 4, category: 'payload', fields: image.fields,
      summary: image.width !== undefined ? `${image.width} × ${image.height} embedded image.` : 'Unreadable image dimensions.',
    };
    regions.push(entry.payload);
    if (image.problem) {
      diagnostics.push({ code: 'IMAGE_HEADER', severity: 'warning', message: image.problem, start: offset, end: entry.payload.end });
    } else if (image.width !== width || image.height !== height) {
      diagnostics.push({ code: 'SIZE_MISMATCH', severity: 'warning', message: `Directory lists ${width} × ${height}, image header gives ${image.width} × ${image.height}.`, start: pos, end: pos + 1 });
    }
  }

  // Account for physical bytes once, including aliases, gaps and trailing data.
  regions.sort((a, b) => a.start - b.start);
  let next = 0;
  const gaps: ByteRegion[] = [];
  function addGap(start: number, end: number) {
    const gap: ByteRegion = {
      id: `gap-${start}`, name: 'Unreferenced data', start, end, colorIndex: 8, category: 'padding',
      summary: 'These bytes belong to no directory entry or image.',
    };
    gaps.push(gap);
    result.bloat.push({ label: gap.name, bytes: end - start + 1, colorIndex: 8, regionId: gap.id });
    diagnostics.push({ code: 'UNREFERENCED_DATA', severity: 'info', message: gap.summary, start, end });
  }
  for (const region of regions) {
    if (region.start > next) addGap(next, region.start - 1);
    if (region.start < next) {
      diagnostics.push({ code: 'SHARED_BYTES', severity: 'warning', message: 'Image resources reference overlapping bytes.', start: region.start, end: Math.min(next - 1, region.end) });
    }
    const unique = region.end - Math.max(next, region.start) + 1;
    if (unique > 0) result.bloat.push({ label: region.name, bytes: unique, colorIndex: region.colorIndex, regionId: region.id });
    next = Math.max(next, region.end + 1);
  }
  if (next < bytes.length) addGap(next, bytes.length - 1);
  if (gaps.length) {
    for (const gap of gaps) regions.push(gap);
    regions.sort((a, b) => a.start - b.start);
  }
  result.summary = `Windows ${cursor ? 'cursor' : 'icon'} with ${count} directory ${count === 1 ? 'entry' : 'entries'}.`;
  return result;
}
