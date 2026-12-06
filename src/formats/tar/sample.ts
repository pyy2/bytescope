import type { SampleFixture } from '../../core/types';

const encoder = new TextEncoder();

function canonical() {
  const bytes = new Uint8Array(2560);
  function header(start: number, name: string, type: string, size: number, link = '') {
    function put(offset: number, text: string) {
      bytes.set(encoder.encode(text), start + offset);
    }
    put(0, name);
    put(100, type === '2' ? '0000777' : '0000644');
    put(108, '0001000');
    put(116, '0000024');
    put(124, size.toString(8).padStart(11, '0'));
    put(136, '14544400200');
    bytes.fill(32, start + 148, start + 156);
    put(156, type);
    put(157, link);
    put(257, 'ustar\0' + '00');
    put(265, 'editor');
    put(297, 'staff');
    put(329, '0000000');
    put(337, '0000000');
    put(345, 'release');
    const sum = bytes.subarray(start, start + 512).reduce((total, byte) => total + byte, 0);
    put(148, sum.toString(8).padStart(6, '0') + '\0 ');
  }
  header(0, 'notes.txt', '0', 6);
  bytes.set(encoder.encode('Hello\n'), 512);
  header(1024, 'latest', '2', 0, 'notes.txt');
  return bytes;
}

function altered() {
  const bytes = new Uint8Array(2560 + 512);
  bytes.set(canonical());
  bytes[104] = 55;
  bytes.set(encoder.encode('draft'), 520);
  bytes.set(encoder.encode('retired manifest\n'), 2560);
  return bytes;
}

export const samples: SampleFixture[] = [
  {
    id: 'notes', name: 'Release notes', fileName: 'notes.tar',
    description: 'A release note and its symbolic link, packed into five USTAR blocks.',
    build: canonical,
  },
  {
    id: 'altered', name: 'Altered release', fileName: 'altered.tar',
    description: 'Edited permissions invalidate the checksum. Draft text survives in padding and after the end marker.',
    build: altered,
  },
];
