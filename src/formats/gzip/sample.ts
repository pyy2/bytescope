import type { SampleFixture } from '../../core/types';

const body = [
  115, 170, 44, 73, 13, 78, 206, 47, 72, 85, 200, 79,
  42, 78, 45, 42, 75, 44, 201, 204, 207, 83, 200, 201,
  79, 231, 2, 0, 191, 193, 132, 158, 26, 0, 0, 0,
];

const header = [31, 139, 8, 8, 0, 0, 0, 0, 0, 3];
const name = [...new TextEncoder().encode('log.txt'), 0];

export const samples: SampleFixture[] = [
  {
    id: 'log',
    name: 'Observation log',
    fileName: 'log.txt.gz',
    description: 'Unix member containing a named observation log.',
    build: () => new Uint8Array([...header, ...name, ...body]),
  },
  {
    id: 'recovered',
    name: 'Recovered archive',
    fileName: 'recovered.gz',
    description: 'Commented archive with an extra field and damaged header checksum.',
    build: () => {
      const damaged = [...header];
      damaged[3] = 30;
      const extra = [6, 0, 66, 67, 2, 0, 0, 0];
      const comment = new TextEncoder().encode('Recovered log');
      return new Uint8Array([...damaged, ...extra, ...name, ...comment, 0, 0, 0, ...body]);
    },
  },
];
