import type { SampleFixture } from '../../core/types';

// Fixed-Huffman stream for "ByteScope observation log\n", followed by CRC32 and ISIZE.
const body = [
  115, 170, 44, 73, 13, 78, 206, 47, 72, 85, 200, 79,
  42, 78, 45, 42, 75, 44, 201, 204, 207, 83, 200, 201,
  79, 231, 2, 0, 191, 193, 132, 158, 26, 0, 0, 0,
];
const header = [0x1f, 0x8b, 8, 8, 0x80, 0, 0x92, 0x65, 2, 3];
const name = [...new TextEncoder().encode('log.txt'), 0];

function observationLog() {
  return new Uint8Array([...header, ...name, ...body]);
}

function recoveredLog() {
  const annotated = [...header];
  annotated[3] = 0x1f;
  const extra = [6, 0, 0x42, 0x53, 2, 0, 1, 0]; // BS recorder revision
  const comment = [...new TextEncoder().encode('Recovered log'), 0];
  const damaged = [...body];
  damaged[damaged.length - 8] ^= 1;
  return new Uint8Array([...annotated, ...extra, ...name, ...comment, 0, 0, ...damaged, 0xde, 0xad]);
}

export const samples: SampleFixture[] = [
  {
    id: 'log', name: 'Observation log', fileName: 'log.txt.gz',
    description: 'Timestamped Unix log with a fixed-Huffman block and a verifiable trailer.',
    build: observationLog,
  },
  {
    id: 'recovered', name: 'Recovered archive', fileName: 'recovered.gz',
    description: 'Annotated recorder export with damaged header and data checksums and two trailing bytes.',
    build: recoveredLog,
  },
];
