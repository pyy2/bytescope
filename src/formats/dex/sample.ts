import type { SampleFixture } from '../../core/types';

// DEX 035 with external references to Example.count and Example.run().
const specimen = [
  100, 101, 120, 10, 48, 51, 53, 0, 188, 30, 191, 57, 243, 106, 4, 249,
  75, 10, 30, 102, 20, 4, 0, 201, 128, 30, 229, 153, 155, 139, 214, 39,
  52, 1, 0, 0, 112, 0, 0, 0, 120, 86, 52, 18, 0, 0, 0, 0,
  0, 0, 0, 0, 208, 0, 0, 0, 5, 0, 0, 0, 112, 0, 0, 0,
  3, 0, 0, 0, 132, 0, 0, 0, 1, 0, 0, 0, 144, 0, 0, 0,
  1, 0, 0, 0, 156, 0, 0, 0, 1, 0, 0, 0, 164, 0, 0, 0,
  0, 0, 0, 0, 0, 0, 0, 0, 132, 0, 0, 0, 176, 0, 0, 0,
  176, 0, 0, 0, 179, 0, 0, 0, 190, 0, 0, 0, 193, 0, 0, 0,
  200, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 2, 0, 0, 0,
  2, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0,
  3, 0, 0, 0, 1, 0, 0, 0, 4, 0, 0, 0, 0, 0, 0, 0,
  1, 73, 0, 9, 76, 69, 120, 97, 109, 112, 108, 101, 59, 0, 1, 86,
  0, 5, 99, 111, 117, 110, 116, 0, 3, 114, 117, 110, 0, 0, 0, 0,
  8, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0,
  1, 0, 0, 0, 5, 0, 0, 0, 112, 0, 0, 0, 2, 0, 0, 0,
  3, 0, 0, 0, 132, 0, 0, 0, 3, 0, 0, 0, 1, 0, 0, 0,
  144, 0, 0, 0, 4, 0, 0, 0, 1, 0, 0, 0, 156, 0, 0, 0,
  5, 0, 0, 0, 1, 0, 0, 0, 164, 0, 0, 0, 2, 32, 0, 0,
  5, 0, 0, 0, 176, 0, 0, 0, 0, 16, 0, 0, 1, 0, 0, 0,
  208, 0, 0, 0,
];

export const samples: SampleFixture[] = [
  {
    id: 'references',
    name: 'Dalvik reference tables',
    fileName: 'references.dex',
    description: 'Five ID pools referencing an integer field and a void method.',
    build: () => new Uint8Array(specimen),
  },
  {
    id: 'damaged-directory',
    name: 'Damaged method directory',
    fileName: 'damaged.dex',
    description: 'A changed method count extends beyond EOF and breaks the checksum.',
    build: () => {
      const bytes = new Uint8Array(specimen);
      bytes[88] = 255;
      return bytes;
    },
  },
];
