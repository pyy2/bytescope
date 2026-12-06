import type { SampleFixture } from '../../core/types';

function buildWeatherLog(): Uint8Array {
  // The second block repeats "rain " using an overlapping match, then ends in "done\n".
  // Fixed checksum bytes keep this fixture independent of the parser's hash implementation.
  return new Uint8Array([
    0x04, 0x22, 0x4d, 0x18,
    0x7c, 0x40, 0x37, 0, 0, 0, 0, 0, 0, 0, 0x45,
    0x0a, 0, 0, 0x80,
    0x73, 0x74, 0x61, 0x74, 0x69, 0x6f, 0x6e, 0x3d, 0x37, 0x0a,
    0x30, 0xa8, 0x3a, 0x40,
    0x0f, 0, 0, 0,
    0x5f, 0x72, 0x61, 0x69, 0x6e, 0x20, 0x05, 0, 0x10,
    0x50, 0x64, 0x6f, 0x6e, 0x65, 0x0a,
    0x1c, 0x40, 0x36, 0xde,
    0, 0, 0, 0,
    0x43, 0xc9, 0xf5, 0x7c,
  ]);
}

function buildAlteredLog(): Uint8Array {
  const bytes = buildWeatherLog();
  bytes[27] = 0x39; // Station 7 changed to station 9 after the frame was sealed.
  return bytes;
}

export const lz4Samples: SampleFixture[] = [
  {
    id: 'weather-log',
    name: 'Station 7 weather log',
    fileName: 'station-7.lz4',
    description: 'A stored station ID and a compressed run of weather observations with block and content checksums.',
    build: buildWeatherLog,
  },
  {
    id: 'altered-log',
    name: 'Altered station record',
    fileName: 'altered-station.lz4',
    description: 'One changed digit breaks the first block checksum and the content checksum. The second block still verifies.',
    build: buildAlteredLog,
  },
];
