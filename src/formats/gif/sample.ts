import type { SampleFixture } from '../../core/types';

export const GIF_PIXEL_BYTES = new Uint8Array([
  0x47, 0x49, 0x46, 0x38, 0x39, 0x61,
  0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00,
  0x00, 0x00, 0x00, 0xff, 0xff, 0xff,
  0x21, 0xf9, 0x04, 0x04, 0x0a, 0x00, 0x00, 0x00,
  0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00,
  0x02, 0x02, 0x44, 0x01, 0x00,
  0x3b,
]);

export function buildGifSample(): Uint8Array {
  return new Uint8Array(GIF_PIXEL_BYTES);
}

export function buildGifForensicSample(): Uint8Array {
  const damaged = new Uint8Array(GIF_PIXEL_BYTES);
  damaged[26] = 0x01;
  return new Uint8Array([...damaged, 0x4d, 0x5a, 0x90, 0x00]);
}

export const gifSamples: SampleFixture[] = [
  {
    id: 'gif-pixel',
    name: '1×1 GIF89a frame',
    fileName: 'pixel.gif',
    description: 'A compact GIF89a image with a two-color global palette, 100 ms graphic control delay, and a complete LZW data stream.',
    build: buildGifSample,
  },
  {
    id: 'gif-forensic-tail',
    name: 'Damaged control block + appended payload',
    fileName: 'evidence.gif',
    description: 'A GIF with a nonzero Graphic Control Extension terminator and executable-like bytes appended after its trailer.',
    build: buildGifForensicSample,
  },
];
