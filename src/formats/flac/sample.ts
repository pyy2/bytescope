import type { SampleFixture } from '../../core/types';

function hex(text: string): number[] {
  return text.trim().split(/\s+/).map(octet => Number.parseInt(octet, 16));
}

function u32(value: number): number[] {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function stringField(value: string, littleEndian = false): number[] {
  const encoded = new TextEncoder().encode(value);
  const length = u32(encoded.length);
  return [...(littleEndian ? length.reverse() : length), ...encoded];
}

function metadata(type: number, payload: number[], last = false): number[] {
  return [type | (last ? 0x80 : 0), ...u32(payload.length).slice(1), ...payload];
}

function seekPoint(sample: number, offset: number): number[] {
  return [...u32(0), ...u32(sample), ...u32(0), ...u32(offset), 0, 192];
}

function buildPulse(damaged: boolean): Uint8Array {
  // Two 192-sample mono constant subframes (+1024, -1024) at 44.1 kHz.
  // Each frame includes its precomputed CRC-8 header and CRC-16 footer.
  const first = hex('ff f8 19 08 00 ba 00 04 00 a8 b1');
  const second = hex('ff f8 19 08 01 bd 00 fc 00 d4 c5');
  if (damaged) first[5] ^= 1;

  const info = metadata(0, [
    ...hex('00 c0 00 c0 00 00 0b 00 00 0b 0a c4 40 f0 00 00 01 80'),
    ...hex('49 b6 dc 6b 45 b5 e2 f1 67 94 5d 06 b7 47 03 ac'),
  ]);
  const tags = metadata(4, [
    ...stringField('ByteScope', true),
    ...u32(2).reverse(),
    ...stringField('TITLE=Calibration pulse', true),
    ...stringField('ARTIST=Signal lab', true),
  ]);
  const seek = metadata(3, [
    ...seekPoint(0, 0),
    ...seekPoint(192, damaged ? 65535 : first.length),
  ]);
  // An 8 × 8 RGB PNG with two diagonal stripes.
  const cover = hex(`
    89 50 4e 47 0d 0a 1a 0a 00 00 00 0d 49 48 44 52 00 00 00 08 00 00 00 08
    08 02 00 00 00 4b 6d 29 dc 00 00 00 2e 49 44 41 54 78 9c 63 90 73 0d 83
    a3 c6 5b fb e0 88 01 ab 28 90 cb 80 55 14 2a 81 29 0a 92 c0 2a 8a 22 81
    e6 0a 06 ac a2 50 09 ac 2e 06 00 35 35 5a 41 55 26 7f 1f 00 00 00 00 49
    45 4e 44 ae 42 60 82
  `);
  const picture = metadata(6, [
    ...u32(3), ...stringField('image/png'), ...stringField('Pulse'),
    ...u32(8), ...u32(8), ...u32(24), ...u32(0), ...u32(cover.length), ...cover,
  ], true);

  return new Uint8Array([...hex('66 4c 61 43'), ...info, ...tags, ...seek, ...picture, ...first, ...second]);
}

export const flacSamples: SampleFixture[] = [
  {
    id: 'calibration-pulse',
    name: 'Calibration pulse',
    fileName: 'calibration-pulse.flac',
    description: 'A two-frame mono pulse with an indexed polarity change, artist tags and a striped PNG cover.',
    build: () => buildPulse(false),
  },
  {
    id: 'damaged-pulse',
    name: 'Broken seek index',
    fileName: 'damaged-pulse.flac',
    description: 'A stale seek point leads beyond EOF and a flipped header checksum marks the first frame.',
    build: () => buildPulse(true),
  },
];
