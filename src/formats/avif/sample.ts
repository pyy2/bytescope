import type { SampleFixture } from '../../core/types';

const ascii = (text: string) => Array.from(text, c => c.charCodeAt(0));
const u32 = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function box(type: string, ...parts: number[][]): number[] {
  const payload = parts.flat();
  return [...u32(8 + payload.length), ...ascii(type), ...payload];
}

function full(type: string, version: number, ...parts: number[][]): number[] {
  return box(type, [version, 0, 0, 0], ...parts);
}

// A 96 × 64 teal seascape and apricot sun, encoded as a still image by libavif.
const picture = [
  0x12, 0x00, 0x0a, 0x06, 0x18, 0x19, 0x6f, 0xfe, 0xc0, 0x84, 0x32, 0x71,
  0x44, 0x68, 0x00, 0x41, 0x04, 0x10, 0xa0, 0xc3, 0x2e, 0x09, 0xe8, 0xe4,
  0x98, 0x6c, 0x86, 0x5a, 0x8f, 0x19, 0xa4, 0x8f, 0xf1, 0x39, 0xa2, 0xa1,
  0x11, 0x8a, 0x97, 0x54, 0x6f, 0x64, 0xb5, 0xd4, 0x9e, 0xbc, 0xbd, 0x5c,
  0x03, 0xd4, 0x77, 0x2c, 0xd9, 0xad, 0xaa, 0xb3, 0x31, 0x81, 0xd8, 0x6d,
  0x07, 0x9e, 0x96, 0x07, 0xa6, 0xe6, 0x65, 0x07, 0xd4, 0x14, 0xc3, 0x0b,
  0x35, 0xc9, 0x56, 0x2d, 0x16, 0x73, 0x63, 0xff, 0xcc, 0x87, 0xb6, 0x71,
  0xb9, 0x84, 0xf4, 0x17, 0x79, 0x4c, 0x90, 0x21, 0xae, 0xc9, 0xe2, 0xdd,
  0xab, 0xd8, 0x98, 0xef, 0x95, 0xea, 0xb5, 0x11, 0xb6, 0xfa, 0x0e, 0x7f,
  0xe6, 0x28, 0x8f, 0xbc, 0x2c, 0xed, 0xa4, 0x70, 0x2a, 0x00, 0x69, 0xa4,
  0xb2, 0xf5, 0x8a, 0x3f, 0x2e,
];

function buildImage(staleOffset: boolean): Uint8Array {
  const ftyp = box('ftyp', ascii('avif'), u32(0), ascii('avifmif1miafMA1B'));
  const handler = full('hdlr', 0, u32(0), ascii('pict'), Array(13).fill(0));
  const primary = full('pitm', 0, [0, 1]);
  const info = full('infe', 2, [0, 1, 0, 0], ascii('av01Color'), [0]);
  const properties = box('ipco',
    full('ispe', 0, u32(96), u32(64)),
    full('pixi', 0, [3, 8, 8, 8]),
    box('av1C', [0x81, 0, 0x0c, 0]),
    box('colr', ascii('nclx'), [0, 1, 0, 13, 0, 6, 0x80]),
  );
  const associations = full('ipma', 0, u32(1), [0, 1, 4, 1, 2, 0x83, 4]);
  function metadata(offset: number) {
    const location = full('iloc', 0, [0x44, 0, 0, 1, 0, 1, 0, 0, 0, 1], u32(offset), u32(picture.length));
    return full('meta', 0, handler, primary, location, full('iinf', 0, [0, 1], info),
      box('iprp', properties, associations));
  }

  const offset = ftyp.length + metadata(0).length + 8;
  const padding = staleOffset ? box('free', Array(1024).fill(0)) : [];
  return Uint8Array.from([...ftyp, ...metadata(offset), ...padding, ...box('mdat', picture)]);
}

export const avifSamples: SampleFixture[] = [
  {
    id: 'tideline',
    name: 'Tideline',
    fileName: 'tideline.avif',
    description: 'A 96 × 64 still with one primary AV1 item and four associated image properties.',
    build: () => buildImage(false),
  },
  {
    id: 'stale-location',
    name: 'Displaced image data',
    fileName: 'displaced.avif',
    description: 'A padding box inserted before the image leaves its extent pointing into unused space.',
    build: () => buildImage(true),
  },
];
