import type { SampleFixture } from '../../core/types';

// Display-space rows. BMP stores these rows bottom first, with BGR channels.
const landscape = [
  'sssssssssssssss',
  'ssssssssssyysss',
  'sssssspsssyysss',
  'sspsspwpsssssss',
  'spwppmmmpssspss',
  'pmmmpmmmmsppwps',
  'ggggggggggggggg',
  'lllllltttllllll',
  'llttlllllllttll',
  'lllllllllllllll',
];
const colors: Record<string, number> = {
  s: 0x648bb8, y: 0xffcf77, p: 0x88979e, w: 0xe9eee6,
  m: 0x41576a, g: 0x466955, l: 0x326b84, t: 0x87bdc5,
};

function buildLandscape(): Uint8Array {
  const width = landscape[0].length;
  const height = landscape.length;
  const stride = Math.ceil(width * 3 / 4) * 4;
  const bytes = new Uint8Array(54 + stride * height);
  const view = new DataView(bytes.buffer);
  bytes.set([0x42, 0x4d]);
  view.setUint32(2, bytes.length, true);
  view.setUint32(10, 54, true);
  view.setUint32(14, 40, true);
  view.setInt32(18, width, true);
  view.setInt32(22, height, true);
  view.setUint16(26, 1, true);
  view.setUint16(28, 24, true);
  view.setUint32(34, stride * height, true);
  view.setInt32(38, 2835, true);
  view.setInt32(42, 2835, true);
  landscape.forEach((row, y) => {
    for (let x = 0; x < width; x++) {
      const rgb = colors[row[x]];
      const offset = 54 + (height - 1 - y) * stride + 3 * x;
      bytes[offset] = rgb & 255;
      bytes[offset + 1] = (rgb >> 8) & 255;
      bytes[offset + 2] = rgb >> 16;
    }
  });
  return bytes;
}

function buildWithTrailer(): Uint8Array {
  const image = buildLandscape();
  const log = new TextEncoder().encode('EXPORT.LOG\r\nsource=alpine-lake\r\nrevision=3\r\n');
  const bytes = new Uint8Array(image.length + log.length);
  bytes.set(image);
  bytes.set(log, image.length);
  return bytes;
}

export const bmpSamples: SampleFixture[] = [
  {
    id: 'alpine-lake', name: 'Alpine lake', fileName: 'alpine-lake.bmp',
    description: 'A bottom-up 24-bit landscape with three padding bytes per scanline.',
    build: buildLandscape,
  },
  {
    id: 'export-trailer', name: 'Appended export log', fileName: 'alpine-export.bmp',
    description: 'A complete bitmap with a plaintext export record beyond its declared file size.',
    build: buildWithTrailer,
  },
];
