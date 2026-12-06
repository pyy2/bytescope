import type { SampleFixture } from '../../core/types';

// A 32 × 32 RGBA diamond with transparent corners.
const pngDiamond =
  'iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAAfUlEQVR42t2XuxEAIAjFXMqFXcaxtLLzL2CU' +
  'O+ukQHg493L5ENNVeHlX4eYSNbiZRA+uLjEDV5NYgYtL7MDFJE7gxxIS8G0JSfiyhAZ8WkITPpSwgDclLOEI' +
  'CWYPIH4BYg4gJiFiFyC2ISIPIBIRIhMiUjHiLkBcRojb8JvKLa9MbsWU5BUAAAAASUVORK5CYII=';

function buildDiamond(): Uint8Array {
  const png = Uint8Array.from(atob(pngDiamond), c => c.charCodeAt(0));
  const dibOffset = 38;
  const side = 16;
  const xorSize = side * side * 4;
  const maskOffset = dibOffset + 40 + xorSize;
  const pngOffset = maskOffset + side * 4;
  const bytes = new Uint8Array(pngOffset + png.length);
  const view = new DataView(bytes.buffer);
  view.setUint16(2, 1, true);
  view.setUint16(4, 2, true);

  function writeEntry(pos: number, dimension: number, start: number, length: number) {
    bytes[pos] = bytes[pos + 1] = dimension;
    view.setUint16(pos + 4, 1, true);
    view.setUint16(pos + 6, 32, true);
    view.setUint32(pos + 8, length, true);
    view.setUint32(pos + 12, start, true);
  }
  writeEntry(6, side, dibOffset, pngOffset - dibOffset);
  writeEntry(22, 32, pngOffset, png.length);
  view.setUint32(dibOffset, 40, true);
  view.setInt32(dibOffset + 4, side, true);
  view.setInt32(dibOffset + 8, side * 2, true);
  view.setUint16(dibOffset + 12, 1, true);
  view.setUint16(dibOffset + 14, 32, true);
  for (let row = 0; row < side; row++) {
    for (let x = 0; x < side; x++) {
      if (Math.abs(x - 7.5) + Math.abs(row - 7.5) < 8) {
        bytes.set([199, 162, 53, 255], dibOffset + 40 + (row * side + x) * 4);
      } else {
        bytes[maskOffset + row * 4 + (x >> 3)] |= 0x80 >> (x % 8);
      }
    }
  }
  bytes.set(png, pngOffset);
  return bytes;
}

export const icoSamples: SampleFixture[] = [
  {
    id: 'diamond', name: 'Diamond icon', fileName: 'diamond.ico',
    description: 'A 16 px masked bitmap and a 32 px PNG of the same diamond.',
    build: buildDiamond,
  },
  {
    id: 'broken-pointer', name: 'Orphaned icon image', fileName: 'orphan.ico',
    description: 'A damaged directory pointer leaves a complete PNG stranded after the bitmap.',
    build: () => {
      const bytes = buildDiamond();
      new DataView(bytes.buffer).setUint32(34, 10, true);
      return bytes;
    },
  },
];
