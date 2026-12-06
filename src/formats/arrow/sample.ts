import type { SampleFixture } from '../../core/types';

// PyArrow IPC V5 file with height_m: int16 and species: utf8.
const canopyFile = [
  'QVJST1cxAAD/////sAAAABAAAAAAAAoADAAGAAUACAAKAAAAAAEEAAwAAAAIAAgAAAAEAAgAAAAE',
  'AAAAAgAAAEQAAAAEAAAA1P///wAAAQUQAAAAHAAAAAQAAAAAAAAABwAAAHNwZWNpZXMABAAEAAQA',
  'AAAQABQACAAGAAcADAAAABAAEAAAAAAAAQIQAAAAJAAAAAQAAAAAAAAACAAAAGhlaWdodF9tAAAA',
  'AAgADAAIAAcACAAAAAAAAAEQAAAA/////8gAAAAUAAAAAAAAAAwAFgAGAAUACAAMAAwAAAAAAwQA',
  'GAAAADAAAAAAAAAAAAAKABgADAAEAAgACgAAAGwAAAAQAAAAAwAAAAAAAAAAAAAABQAAAAAAAAAA',
  'AAAAAQAAAAAAAAAIAAAAAAAAAAYAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAEAAAAAAA',
  'AAAgAAAAAAAAAAkAAAAAAAAAAAAAAAIAAAADAAAAAAAAAAEAAAAAAAAAAwAAAAAAAAAAAAAAAAAA',
  'AAUAAAAAAAAAHwAAABMAAAAAAAAAAwAAAAYAAAAJAAAAb2FrZmlyYXNoAAAAAAAAAP////8AAAAA',
  'EAAAAAwAFAAGAAgADAAQAAwAAAAAAAQANAAAACQAAAAEAAAAAQAAAMAAAAAAAAAA0AAAAAAAAAAw',
  'AAAAAAAAAAAAAAAIAAgAAAAEAAgAAAAEAAAAAgAAAEQAAAAEAAAA1P///wAAAQUQAAAAHAAAAAQA',
  'AAAAAAAABwAAAHNwZWNpZXMABAAEAAQAAAAQABQACAAGAAcADAAAABAAEAAAAAAAAQIQAAAAJAAA',
  'AAQAAAAAAAAACAAAAGhlaWdodF9tAAAAAAgADAAIAAcACAAAAAAAAAEQAAAA2AAAAEFSUk9XMQ==',
].join('');

function buildCanopy(): Uint8Array {
  return Uint8Array.from(atob(canopyFile), character => character.charCodeAt(0));
}

function buildShiftedBuffer(): Uint8Array {
  const bytes = buildCanopy();
  // Shift the second buffer's body-relative offset from 8 to 9.
  new DataView(bytes.buffer).setBigInt64(296, 9n, true);
  return bytes;
}

export const arrowSamples: SampleFixture[] = [
  {
    id: 'canopy-survey',
    name: 'Canopy survey',
    fileName: 'canopy.arrow',
    description: 'Three trees, two columns, and one missing height in a single record batch.',
    build: buildCanopy,
  },
  {
    id: 'shifted-heights',
    name: 'Misaligned heights',
    fileName: 'shifted-heights.feather',
    description: 'A damaged buffer descriptor places the height values one byte past their alignment boundary.',
    build: buildShiftedBuffer,
  },
];
