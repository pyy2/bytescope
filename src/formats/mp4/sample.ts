import type { SampleFixture } from '../../core/types';

const zeros = (n: number) => Array<number>(n).fill(0);
const ascii = (s: string) => Array.from(s, c => c.charCodeAt(0));
const word = (n: number) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const words = (...values: number[]) => values.flatMap(word);

function box(type: string, ...parts: number[][]) {
  const body = parts.flat();
  return [...word(8 + body.length), ...ascii(type), ...body];
}

function full(type: string, flags: number, ...parts: number[][]) {
  return box(type, word(flags), ...parts);
}

const matrix = words(65536, 0, 0, 0, 65536, 0, 0, 0, 1 << 30);
const ftyp = box('ftyp', ascii('isom'), word(512), ascii('isommp42'));
// Each access unit decodes to 1024 silent mono AAC-LC samples at 48 kHz.
const mdat = box('mdat', [0, 0, 32, 7, 0, 0, 32, 7, 0, 0, 32, 7]);

function movie(chunkOffset: number, mediaScale = 48000) {
  const mvhd = full('mvhd', 0, words(0, 0, 1000, 64, 65536), [1, 0], zeros(10),
    matrix, zeros(24), word(2));
  const tkhd = full('tkhd', 3, words(0, 0, 1, 0, 64), zeros(12), [1, 0, 0, 0],
    matrix, words(0, 0));
  const mdhd = full('mdhd', 0, words(0, 0, mediaScale, 3072), [0x55, 0xc4, 0, 0]);
  const hdlr = full('hdlr', 0, word(0), ascii('soun'), zeros(12), ascii('Mono AAC'), [0]);
  const dinf = box('dinf', full('dref', 0, word(1), full('url ', 1)));
  const esds = full('esds', 0, [
    0x03, 25, 0, 1, 0,                         // ES descriptor
    0x04, 17, 0x40, 0x15, 0, 0, 4, ...words(1500, 1500),
    0x05, 2, 0x11, 0x88,                       // AAC-LC, 48 kHz, mono
    0x06, 1, 2,
  ]);
  const mp4a = box('mp4a', zeros(6), [0, 1], zeros(8), [0, 2, 0, 16],
    zeros(4), word(48000 * 65536), esds);
  const stbl = box('stbl',
    full('stsd', 0, word(1), mp4a),
    full('stts', 0, words(1, 3, 1024)),
    full('stsc', 0, words(1, 1, 3, 1)),
    full('stsz', 0, words(4, 3)),
    full('stco', 0, words(1, chunkOffset)),
  );
  const minf = box('minf', full('smhd', 0, word(0)), dinf, stbl);
  return box('moov', mvhd, box('trak', tkhd, box('mdia', mdhd, hdlr, minf)));
}

export const mp4Samples: SampleFixture[] = [
  {
    id: 'canonical',
    name: 'Fast-start AAC movie',
    fileName: 'sample.mp4',
    description: 'Three AAC frames with a 64 ms timeline and a self-contained audio track.',
    build: () => {
      const firstFrame = ftyp.length + movie(0).length + 8;
      return Uint8Array.from([...ftyp, ...movie(firstFrame), ...mdat]);
    },
  },
  {
    id: 'slow-start',
    name: 'Damaged slow-start export',
    fileName: 'forensic.mov',
    description: 'Media precedes the index. The audio clock is zero and the final free box is cut short.',
    build: () => Uint8Array.from([
      ...ftyp, ...mdat, ...movie(ftyp.length + 8, 0), ...word(4096), ...ascii('free'), ...zeros(12),
    ]),
  },
];
