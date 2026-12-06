import type { SampleFixture } from '../../core/types';
import { HDF5_SIGNATURE, metadataChecksum } from './parser';

function u64(value: number): number[] {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(value), true);
  return Array.from(bytes);
}

const absent = Array<number>(8).fill(0xff);

function message(type: number, body: number[], flags = 0): number[] {
  return [type, body.length & 255, body.length >>> 8, flags, ...body];
}

function seal(bytes: Uint8Array, start: number, checksumAt: number) {
  const dv = new DataView(bytes.buffer);
  dv.setUint32(checksumAt, metadataChecksum(bytes, start, checksumAt), true);
}

function objectHeader(bytes: Uint8Array, start: number, messages: number[][]) {
  const body = messages.flat();
  bytes.set([0x4f, 0x48, 0x44, 0x52, 2, 0, body.length, ...body], start);
  seal(bytes, start, start + 7 + body.length);
}

function superblock(bytes: Uint8Array, eof: number) {
  bytes.set([...HDF5_SIGNATURE, 3, 8, 8, 0, ...u64(0), ...absent, ...u64(eof), ...u64(48)]);
  seal(bytes, 0, 44);
}

function buildThermistor(): Uint8Array {
  const name = Array.from(new TextEncoder().encode('temperature_mK'));
  const dataset = 128;
  const readings = [294150, 294186, 294173, 294191, 294208, 294219];
  const samples = new Uint8Array(4 * readings.length);
  const dv = new DataView(samples.buffer);
  readings.forEach((value, i) => dv.setInt32(4 * i, value, true));
  const datasetMessages = [
    message(1, [2, 1, 0, 1, ...u64(readings.length)]), // Simple rank-one dataspace
    message(3, [0x10, 8, 0, 0, 4, 0, 0, 0, 0, 0, 32, 0], 1), // H5T_STD_I32LE
    message(8, [3, 0, samples.length, 0, ...samples]), // Compact, inline storage
  ];
  const bytes = new Uint8Array(dataset + 11 + datasetMessages.flat().length);
  superblock(bytes, bytes.length);
  objectHeader(bytes, 48, [
    message(2, [0, 0, ...absent, ...absent]),
    message(10, [0, 0], 1),
    message(6, [1, 0, name.length, ...name, ...u64(dataset)]),
  ]);
  objectHeader(bytes, dataset, datasetMessages);
  return bytes;
}

// A partial disk capture of a dense group. Both index headers survived, while
// the heap's direct block and B-tree leaf were in the missing part of the file.
function buildInterruptedCapture(): Uint8Array {
  const bytes = new Uint8Array(320);
  superblock(bytes, 2048);
  objectHeader(bytes, 48, [
    message(2, [0, 0, ...u64(112), ...u64(272)]),
    message(10, [0, 0], 1),
  ]);

  const heap = 112;
  bytes.set([
    0x46, 0x52, 0x48, 0x50, 0, 7, 0, 0, 0, 2,
    0, 16, 0, 0, ...u64(0), ...absent, // Managed objects up to 4096 B
    ...u64(0), ...absent, ...u64(512), ...u64(512), ...u64(512), ...u64(9),
    ...u64(0), ...u64(0), ...u64(0), ...u64(0),
    4, 0, ...u64(512), ...u64(65536), 32, 0, 1, 0,
    ...u64(1024), 0, 0,
  ], heap);
  seal(bytes, heap, heap + 142);

  const tree = 272;
  bytes.set([
    0x42, 0x54, 0x48, 0x44, 0, 5, // Name hash and seven-byte heap ID
    0, 2, 0, 0, 11, 0, 0, 0, 100, 40,
    ...u64(512), 9, 0, ...u64(9),
  ], tree);
  seal(bytes, tree, tree + 34);
  bytes[tree + 16] ^= 0x80; // A flipped bit in the encoded leaf address.
  return bytes;
}

export const hdf5Samples: SampleFixture[] = [
  {
    id: 'thermistor',
    name: 'Thermistor trace',
    fileName: 'thermistor.h5',
    description: 'Six millikelvin readings in a compact int32 dataset linked from the root group.',
    build: buildThermistor,
  },
  {
    id: 'interrupted-capture',
    name: 'Interrupted index capture',
    fileName: 'capture.hdf5',
    description: 'A surviving fractal heap header and a damaged name-index B-tree from a truncated dense group.',
    build: buildInterruptedCapture,
  },
];
