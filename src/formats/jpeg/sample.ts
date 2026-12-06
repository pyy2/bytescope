import type { SampleFixture } from '../../core/types';

function segment(marker: number, payload: number[]): number[] {
  const length = payload.length + 2;
  return [
    0xff,
    marker,
    (length >>> 8) & 0xff,
    length & 0xff,
    ...payload,
  ];
}

function buildExifPayload(includeGps: boolean): number[] {
  const exifPrefix = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];
  const tiffHeader = [0x49, 0x49, 0x2a, 0x00, 0x08, 0x00, 0x00, 0x00];
  const entryCount = includeGps ? 2 : 1;
  const orientationEntry = [
    0x12, 0x01, // Orientation tag 0x0112
    0x03, 0x00, // SHORT
    0x01, 0x00, 0x00, 0x00, // One value
    0x01, 0x00, 0x00, 0x00, // Value 1 (normal orientation)
  ];
  const gpsEntry = [
    0x25, 0x88, // GPS IFD pointer tag 0x8825
    0x04, 0x00, // LONG
    0x01, 0x00, 0x00, 0x00, // One value
    0x26, 0x00, 0x00, 0x00, // GPS IFD at TIFF-relative offset 38
  ];
  const ifd0 = [
    entryCount, 0x00,
    ...orientationEntry,
    ...(includeGps ? gpsEntry : []),
    0x00, 0x00, 0x00, 0x00, // Next IFD offset
  ];
  const gpsIfd = includeGps ? [0x00, 0x00, 0x00, 0x00, 0x00, 0x00] : [];
  return [...exifPrefix, ...tiffHeader, ...ifd0, ...gpsIfd];
}

function buildJpeg(includeGps: boolean): Uint8Array {
  const jfifPayload = [
    0x4a, 0x46, 0x49, 0x46, 0x00, // JFIF\0
    0x01, 0x01, 0x00, // Version and units
    0x00, 0x48, 0x00, 0x48, // 72 × 72 DPI
    0x00, 0x00, // No embedded thumbnail
  ];
  const quantizationPayload = [0x00, ...new Array<number>(64).fill(16)];
  const dcHuffman = [0x00, 1, ...new Array<number>(15).fill(0), 0x00];
  const acHuffman = [0x10, 1, ...new Array<number>(15).fill(0), 0x00];
  const sof0Payload = [
    0x08, 0x00, 0x01, 0x00, 0x01, 0x03,
    0x01, 0x11, 0x00,
    0x02, 0x11, 0x00,
    0x03, 0x11, 0x00,
  ];
  const dhtPayload = [...dcHuffman, ...acHuffman];
  const sosPayload = [
    0x03,
    0x01, 0x00,
    0x02, 0x11,
    0x03, 0x11,
    0x00, 0x3f, 0x00,
  ];

  const bytes = [
    0xff, 0xd8,
    ...segment(0xe0, jfifPayload),
    ...segment(0xe1, buildExifPayload(includeGps)),
    ...segment(0xdb, quantizationPayload),
    ...segment(0xc0, sof0Payload),
    ...segment(0xc4, dhtPayload),
    ...segment(0xda, sosPayload),
    0x2a, 0xff, 0x00, 0x7f, 0xff, 0xd0, 0x13,
    0xff, 0xd9,
  ];
  return new Uint8Array(bytes);
}

export function buildJpegSample(): Uint8Array {
  return buildJpeg(false);
}

export function buildJpegForensicSample(): Uint8Array {
  const bytes = buildJpeg(true);
  const dqtMarker = bytes.findIndex((value, index) => value === 0xff && bytes[index + 1] === 0xdb);
  if (dqtMarker >= 0) bytes[dqtMarker + 5] = 0;
  return new Uint8Array([...bytes, 0x4d, 0x5a, 0x90, 0x00]);
}

export const jpegSamples: SampleFixture[] = [
  {
    id: 'jpeg-canonical',
    name: 'Baseline 1 × 1 JPEG',
    fileName: 'pixel.jpg',
    description: 'A compact baseline JFIF image with EXIF orientation, one quantization table, Huffman tables, and a stuffed scan byte.',
    build: buildJpegSample,
  },
  {
    id: 'jpeg-forensic',
    name: 'GPS metadata and damaged quantization',
    fileName: 'evidence.jpeg',
    description: 'EXIF GPS location metadata, a zero quantization coefficient, and executable-like bytes after EOI.',
    build: buildJpegForensicSample,
  },
];
