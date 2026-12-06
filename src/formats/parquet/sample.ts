import type { SampleFixture } from '../../core/types';

// PyArrow 21, uncompressed, row_group_size=2, dictionary encoding on station.
// Rows: (E,12), (W,19), (E,13), (W,18). Keep the writer output independent
// of the reader, including its optional compact-protocol metadata fields.
const stationReadings = `50 41 52 31 15 04 15 14 15 14 4c 15 04 15 00 12 00 00 01 00 00 00 45 01
00 00 00 57 15 00 15 12 15 12 2c 15 04 15 10 15 06 15 06 1c 00 00 00 02
00 00 00 04 01 01 03 02 15 00 15 1c 15 1c 2c 15 04 15 00 15 06 15 06 1c
00 00 00 02 00 00 00 04 01 0c 00 00 00 13 00 00 00 15 04 15 14 15 14 4c
15 04 15 00 12 00 00 01 00 00 00 45 01 00 00 00 57 15 00 15 12 15 12 2c
15 04 15 10 15 06 15 06 1c 00 00 00 02 00 00 00 04 01 01 03 02 15 00 15
1c 15 1c 2c 15 04 15 00 15 06 15 06 1c 00 00 00 02 00 00 00 04 01 0d 00
00 00 12 00 00 00 15 04 19 3c 35 00 18 06 73 63 68 65 6d 61 15 04 00 15
0c 25 02 18 07 73 74 61 74 69 6f 6e 25 00 4c 1c 00 00 00 15 02 25 02 18
07 72 65 61 64 69 6e 67 00 16 08 19 2c 19 2c 26 00 1c 15 0c 19 35 00 06
10 19 18 07 73 74 61 74 69 6f 6e 15 00 16 04 16 68 16 68 26 38 26 08 29
2c 15 04 15 00 15 02 00 15 00 15 10 15 02 00 3c 16 04 19 06 19 26 00 04
00 00 00 26 00 1c 15 02 19 25 06 00 19 18 07 72 65 61 64 69 6e 67 15 00
16 04 16 42 16 42 26 70 49 1c 15 00 15 00 15 02 00 3c 29 06 19 26 00 04
00 00 00 16 aa 01 16 04 26 08 16 aa 01 00 19 2c 26 00 1c 15 0c 19 35 00
06 10 19 18 07 73 74 61 74 69 6f 6e 15 00 16 04 16 68 16 68 26 e2 01 26
b2 01 29 2c 15 04 15 00 15 02 00 15 00 15 10 15 02 00 3c 16 04 19 06 19
26 00 04 00 00 00 26 00 1c 15 02 19 25 06 00 19 18 07 72 65 61 64 69 6e
67 15 00 16 04 16 42 16 42 26 9a 02 49 1c 15 00 15 00 15 02 00 3c 29 06
19 26 00 04 00 00 00 16 aa 01 16 04 26 b2 01 16 aa 01 00 28 20 70 61 72
71 75 65 74 2d 63 70 70 2d 61 72 72 6f 77 20 76 65 72 73 69 6f 6e 20 32
31 2e 30 2e 30 19 2c 1c 00 00 1c 00 00 00 58 01 00 00 50 41 52 31`;

function readings(): Uint8Array {
  return Uint8Array.from(stationReadings.split(/\s+/), byte => Number.parseInt(byte, 16));
}

export const parquetSamples: SampleFixture[] = [
  {
    id: 'station-readings',
    name: 'Station readings',
    fileName: 'stations.parquet',
    description: 'Two row groups with local station dictionaries and plain INT32 readings.',
    build: readings,
  },
  {
    id: 'damaged-dictionary',
    name: 'Damaged station dictionary',
    fileName: 'damaged-stations.parquet',
    description: 'The first dictionary page claims a body larger than its entire column chunk.',
    build: () => {
      const bytes = readings();
      bytes[9] = 126; // Compact i32: 63 compressed bytes instead of 10.
      return bytes;
    },
  },
];
