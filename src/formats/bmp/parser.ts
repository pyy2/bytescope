import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

export interface PixelLayout {
  width: number;
  height: number;
  topDown: boolean;
  bytesPerPixel: number;
  stride: number;
  offset: number;
}

export function pixelOffset(layout: PixelLayout, x: number, y: number): number {
  const row = layout.topDown ? y : layout.height - 1 - y;
  return layout.offset + row * layout.stride + x * layout.bytesPerPixel;
}

export function detectBmp(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[0] === 0x42 && bytes[1] === 0x4d;
}

function field(key: string, value: string | number, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

export function parseBmp(bytes: Uint8Array): ParsedFile {
  const length = bytes.length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, length);
  const u16 = (p: number) => view.getUint16(p, true);
  const u32 = (p: number) => view.getUint32(p, true);
  const i32 = (p: number) => view.getInt32(p, true);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  let layout: PixelLayout | undefined;

  function issue(code: string, message: string, start: number, end: number,
    severity: FormatDiagnostic['severity'] = 'error') {
    const range = length ? { start: Math.min(start, length - 1), end: Math.min(end, length - 1) } : {};
    diagnostics.push({ code, message, severity, ...range });
  }

  function region(id: string, name: string, start: number, limit: number,
    category: ByteRegion['category'], colorIndex: ByteRegion['colorIndex'], summary: string,
    fields?: DecodedField[]) {
    const end = Math.min(limit, length) - 1;
    if (start <= end) regions.push({ id, name, start, end, category, colorIndex, summary, fields });
  }

  function finish(summary: string): ParsedFile {
    return {
      formatId: 'bmp',
      formatName: 'BMP Bitmap',
      summary, regions, diagnostics,
      data: layout,
      bloat: regions.map(r => ({
        label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
      })),
    };
  }

  const headerFields: DecodedField[] = [];
  region('file', 'BITMAPFILEHEADER', 0, 14, 'header', 1, 'Signature, file length and pixel-array pointer.', headerFields);
  if (length >= 2 && !detectBmp(bytes)) {
    issue('BAD_SIGNATURE', 'Expected the BM signature.', 0, 1);
    return finish('Invalid bitmap signature.');
  }
  if (length < 14) {
    issue('SHORT_FILE_HEADER', 'The bitmap file header requires 14 bytes.', 0, 13);
    return finish('Incomplete bitmap file header.');
  }

  const fileSize = u32(2);
  const offset = u32(10);
  headerFields.push(
    field('Signature', 'BM', 0, 2), field('File size', fileSize, 2, 4),
    field('Reserved 1', u16(6), 6, 2), field('Reserved 2', u16(8), 8, 2),
    field('Pixel array offset', offset, 10, 4),
  );
  if (fileSize !== length) {
    issue('FILE_SIZE_MISMATCH', `Header declares ${fileSize} bytes. The input contains ${length}.`, 2, 5, 'warning');
  }
  if (u32(6) !== 0) issue('RESERVED_FIELDS', 'Reserved file header words must be zero.', 6, 9, 'warning');

  const dibSize = length >= 18 ? u32(14) : 0;
  const dibEnd = 14 + dibSize;
  const fields: DecodedField[] = [];
  const knownInfo = [40, 52, 56, 108, 124].includes(dibSize);
  const dibName = dibSize === 40 ? 'BITMAPINFOHEADER' : 'DIB header';
  region('dib', dibName, 14, Math.max(18, dibEnd), 'header', 2, 'Dimensions, storage order and color encoding.', fields);
  if (length >= 18) fields.push(field('DIB size', dibSize, 14, 4));
  if (length < 18 || length < dibEnd) {
    issue('SHORT_DIB', 'The input ends inside the DIB header.', 14, length - 1);
    return finish('Incomplete DIB header.');
  }
  if (!knownInfo) {
    issue('UNSUPPORTED_DIB', `Cannot decode the ${dibSize}-byte DIB header.`, 14, 17, 'warning');
    return finish('Unrecognized DIB layout.');
  }

  const width = i32(18);
  const signedHeight = i32(22);
  const height = Math.abs(signedHeight);
  const planes = u16(26);
  const depth = u16(28);
  const compression = u32(30);
  const imageSize = u32(34);
  fields.push(
    field('Width', width, 18, 4), field('Height', signedHeight, 22, 4),
    field('Planes', planes, 26, 2), field('Bits per pixel', depth, 28, 2),
    field('Compression', compression, 30, 4), field('Image size', imageSize, 34, 4),
    field('Horizontal pixels per metre', i32(38), 38, 4), field('Vertical pixels per metre', i32(42), 42, 4),
    field('Colors used', u32(46), 46, 4), field('Important colors', u32(50), 50, 4),
  );
  if (offset < dibEnd || offset > length) {
    issue('INVALID_PIXEL_OFFSET', `Pixel offset ${offset} falls inside the headers or beyond the file.`, 10, 13);
    return finish('Invalid pixel array pointer.');
  }
  const colorsUsed = u32(46);
  const indexed = depth === 1 || depth === 4 || depth === 8;
  const paletteCount = colorsUsed || (indexed ? 2 ** depth : 0);
  const bitfields = compression === 3 || compression === 6;
  const maskBytes = dibSize === 40 && bitfields ? (compression === 6 ? 16 : 12) : 0;
  const paletteStart = dibEnd + maskBytes;
  const paletteEnd = paletteStart + paletteCount * 4;
  region('masks', 'Channel masks', dibEnd, Math.min(paletteStart, offset), 'metadata', 4,
    'Bit masks identifying the color channels.');
  region('palette', 'Color table', paletteStart, Math.min(paletteEnd, offset), 'metadata', 3,
    'Four bytes per color table entry, in blue, green, red, reserved order.');
  region('before-pixels', 'Before pixel array', paletteEnd, offset, 'padding', 6,
    'Gap between the bitmap metadata and the first scanline.');
  if (offset < paletteEnd) {
    issue('METADATA_OVERLAP', 'The pixel pointer overlaps the masks or color table.', 10, 13);
  }
  if (indexed && paletteCount > 2 ** depth) {
    issue('INVALID_PALETTE_SIZE', 'Color table exceeds the number of available indexes.', 46, 49);
  }
  if (signedHeight < 0 && compression !== 0 && !bitfields) {
    issue('COMPRESSED_TOP_DOWN', 'Compressed scanlines require a positive height.', 22, 25);
  }
  if (width <= 0 || height === 0) issue('INVALID_DIMENSIONS', 'Expected positive width and nonzero height.', 18, 25);
  if (planes !== 1) issue('INVALID_PLANES', 'BMP requires exactly one plane.', 26, 27);
  const validDepth = [1, 4, 8, 16, 24, 32].includes(depth);
  let size = imageSize || length - offset;
  if (compression === 0 && !validDepth) {
    issue('INVALID_DEPTH', `Unsupported RGB bit depth ${depth}.`, 28, 29);
  }
  if ((compression === 0 || bitfields) && validDepth && width > 0 && height > 0) {
    const stride = Math.ceil(width * depth / 32) * 4;
    size = stride * height;
    if (imageSize && imageSize !== size) {
      issue('IMAGE_SIZE_MISMATCH', 'Image size disagrees with the padded scanline length times height.', 34, 37, 'warning');
    }
    if (compression === 0 && offset >= paletteEnd && planes === 1 && (depth === 24 || depth === 32)) {
      layout = { width, height, topDown: signedHeight < 0, bytesPerPixel: depth / 8, stride, offset };
    }
  }
  if (size > length - offset) {
    issue('SHORT_PIXELS', 'The pixel array extends past the end of the file.', offset, length - 1);
  }
  const limit = offset + size;
  region('pixels', 'Pixel array', offset, limit, 'payload', 5, 'Encoded image data, including scanline padding.');
  region('tail', 'After pixel array', limit, length, 'trailer', 7, 'Additional bytes following the image data.');
  if (fileSize >= limit && fileSize < length) {
    issue('APPENDED_DATA', `${length - fileSize} bytes follow the declared bitmap file.`, fileSize, length - 1, 'warning');
  }
  return finish(`${width} × ${height} bitmap · ${depth} bpp · ${signedHeight < 0 ? 'top-down' : 'bottom-up'}`);
}
