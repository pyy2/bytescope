import type { SampleFixture } from '../../core/types';

function canonical() {
  const bytes = new Uint8Array(2048);
  const encoder = new TextEncoder();
  function put(offset: number, value: string) {
    bytes.set(encoder.encode(value), offset);
  }
  put(0, 'notes.txt');
  put(100, '0000644');
  put(108, '0001000');
  put(116, '0001000');
  put(124, '00000000006');
  put(136, '14524770400');
  bytes.fill(32, 148, 156);
  put(156, '0');
  put(257, 'ustar\0' + '00');
  put(265, 'editor');
  put(297, 'staff');
  const sum = bytes.subarray(0, 512).reduce((total, byte) => total + byte, 0);
  put(148, sum.toString(8).padStart(6, '0') + '\0 ');
  put(512, 'Hello\n');
  return bytes;
}

export const samples: SampleFixture[] = [
  {
    id: 'notes', name: 'Archived notes', fileName: 'notes.tar',
    description: 'A text file followed by alignment padding and two end blocks.',
    build: canonical,
  },
  {
    id: 'altered', name: 'Altered permissions', fileName: 'altered.tar',
    description: 'A permission digit changed after the header checksum was written.',
    build() {
      const bytes = canonical();
      bytes[104] = 55;
      return bytes;
    },
  },
];
