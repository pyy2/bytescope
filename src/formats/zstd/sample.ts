import type { SampleFixture } from '../../core/types';

function buildStationLog(): Uint8Array {
  return new Uint8Array([
    0x28, 0xb5, 0x2f, 0xfd,
    0x24, 167,                       // Single segment with content checksum.
    0x58, 0, 0,                     // Raw block, 11 bytes.
    ...new TextEncoder().encode('station=03\n'),
    0xc2, 0, 0, 0x2d,               // RLE block, 24 hyphens.
    0x95, 0, 0,                     // Final compressed block, 18 stored bytes.
    0x58, ...new TextEncoder().encode('\ntemp=21.8\n'),
    0x01, 0x00, 0xd6, 0x69, 0xf1, 0x02, // One sequence repeats the reading.
    0xb4, 0x61, 0xfa, 0x93,         // Low 32 bits of XXH64 of the log.
  ]);
}

function buildInterruptedCapture(): Uint8Array {
  const tag = new TextEncoder().encode('capture=station-03');
  return new Uint8Array([
    0x5a, 0x2a, 0x4d, 0x18, tag.length, 0, 0, 0,
    ...tag,
    0x28, 0xb5, 0x2f, 0xfd, 0x00, 0x0b, // Streaming frame, 2816-byte window.
    0x61, 0, 0,                         // Final raw block declares 12 bytes.
    ...new TextEncoder().encode('temp='),
  ]);
}

export const zstdSamples: SampleFixture[] = [
  {
    id: 'station-log',
    name: 'Weather station log',
    fileName: 'station-03.log.zst',
    description: 'A checksummed sensor log with a raw station ID, a run-length divider and compressed temperature readings.',
    build: buildStationLog,
  },
  {
    id: 'interrupted-capture',
    name: 'Interrupted capture',
    fileName: 'capture.zstd',
    description: 'A skippable acquisition tag precedes a streaming frame cut short during its final reading.',
    build: buildInterruptedCapture,
  },
];
