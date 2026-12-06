import type { SampleFixture } from '../../core/types';

// A 4 × 4 grayscale contact sheet, split into two independently addressed strips.
function buildContactSheet(littleEndian: boolean, damaged: boolean): Uint8Array {
  const bytes = new Uint8Array(248);
  const view = new DataView(bytes.buffer);
  const short = (at: number, value: number) => view.setUint16(at, value, littleEndian);
  const long = (at: number, value: number) => view.setUint32(at, value, littleEndian);
  const entry = (at: number, tag: number, type: number, count: number, value: number) => {
    short(at, tag);
    short(at + 2, type);
    long(at + 4, count);
    if (type === 3 && count === 1) short(at + 8, value);
    else long(at + 8, value);
  };

  bytes.fill(littleEndian ? 0x49 : 0x4d, 0, 2);
  short(2, 42);
  long(4, 8);
  short(8, 13);
  entry(10, 256, 3, 1, 4);
  entry(22, 257, 3, 1, 4);
  entry(34, 258, 3, 1, 8);
  entry(46, 259, 3, 1, 1);
  entry(58, 262, 3, 1, 1);
  entry(70, 273, 4, 2, 224);
  entry(82, 277, 3, 1, 1);
  entry(94, 278, 4, 1, 2);
  entry(106, 279, 3, 2, 0);
  short(114, 8);
  short(116, 8);
  entry(118, 282, 5, 1, 208);
  entry(130, 283, 5, 1, 216);
  entry(142, 296, 3, 1, 2);
  entry(154, 34665, 4, 1, 170);
  long(166, damaged ? 8 : 0);

  short(170, 1);
  entry(172, 36867, 2, 20, 188);
  bytes.set(new TextEncoder().encode('2024:03:16 12:30:00'), 188);
  long(208, 72);
  long(212, 1);
  long(216, 72);
  long(220, 1);
  long(224, 232);
  long(228, damaged ? 4096 : 240);
  for (let i = 0; i < 16; i++) bytes[232 + i] = i * 17;
  return bytes;
}

export const tiffSamples: SampleFixture[] = [
  {
    id: 'contact-sheet',
    name: 'Grayscale contact sheet',
    fileName: 'contact-sheet.tif',
    description: 'Little-endian 4 × 4 gradient with two strips and an EXIF capture time.',
    build: () => buildContactSheet(true, false),
  },
  {
    id: 'broken-directory',
    name: 'Damaged scan',
    fileName: 'damaged-scan.tiff',
    description: 'Big-endian scan with a circular page link and a displaced second strip.',
    build: () => buildContactSheet(false, true),
  },
];
