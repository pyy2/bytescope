import type { SampleFixture } from '../../core/types';

export const cborSamples: SampleFixture[] = [
  {
    id: 'meter-reading',
    name: 'Meter reading',
    fileName: 'meter-reading.cbor',
    description: 'A self-described record with an epoch timestamp, a lifetime pulse counter, and three readings.',
    build: () => Uint8Array.of(
      0xd9, 0xd9, 0xf7, 0xa3,
      0x00, 0xc1, 0x1a, 0x65, 0x92, 0x00, 0x80, // Unix time 1704067200
      0x01, 0xc2, 0x49, 1, 0, 0, 0, 0, 0, 0, 0, 0, // 2^64
      0x02, 0x83, 0x14, 0x15, 0x16,
    ),
  },
  {
    id: 'padded-meter',
    name: 'Padded meter record',
    fileName: 'padded-meter.cbor',
    description: 'A streaming encoder wrote an indefinite map and spent eight argument bytes encoding a reading of 20.',
    build: () => Uint8Array.of(
      0xbf, 0x67, 0x72, 0x65, 0x61, 0x64, 0x69, 0x6e, 0x67,
      0x1b, 0, 0, 0, 0, 0, 0, 0, 20, 0xff,
    ),
  },
];
