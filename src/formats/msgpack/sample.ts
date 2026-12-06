import type { SampleFixture } from '../../core/types';

export const msgpackSamples: SampleFixture[] = [
  {
    id: 'weather-station',
    name: 'Weather station report',
    fileName: 'station.msgpack',
    description: 'A station identifier, three signed temperature readings, and a binary sensor signature.',
    build: () => Uint8Array.of(
      0x83,
      0xa2, 0x69, 0x64,                       // id
      0xa3, 0x57, 0x30, 0x37,                 // W07
      0xa4, 0x74, 0x65, 0x6d, 0x70,           // temp
      0x93, 0xfd, 0x00, 0x07,                 // [-3, 0, 7]
      0xa3, 0x73, 0x69, 0x67,                 // sig
      0xc4, 0x03, 0xd4, 0x00, 0xff,
    ),
  },
  {
    id: 'wide-capture',
    name: 'Oversized capture header',
    fileName: 'capture.mp',
    description: 'A recorder stores its channel as a typed extension and wraps a two-byte sample in a bin32 frame.',
    build: () => Uint8Array.of(
      0x92,
      0xd5, 0x03, 0x00, 0x12,
      0xc6, 0x00, 0x00, 0x00, 0x02, 0x48, 0x09,
    ),
  },
];
