import type { SampleFixture } from '../../core/types';

interface WebpChunkInput {
  fourcc: string;
  payload: Uint8Array;
}

function fourCC(value: string): number[] {
  return Array.from(value, (character) => character.charCodeAt(0));
}

function writeUint32LE(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

function writeUint24LE(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff];
}

function makeChunk({ fourcc: id, payload }: WebpChunkInput): number[] {
  const chunk = [...fourCC(id), ...writeUint32LE(payload.length), ...payload];
  if (payload.length % 2 === 1) chunk.push(0);
  return chunk;
}

function makeRiff(chunks: WebpChunkInput[], declaredSizeAdjustment = 0): Uint8Array {
  const chunkBytes = chunks.flatMap(makeChunk);
  const riffSize = 4 + chunkBytes.length + declaredSizeAdjustment;
  return new Uint8Array([
    ...fourCC('RIFF'),
    ...writeUint32LE(riffSize),
    ...fourCC('WEBP'),
    ...chunkBytes,
  ]);
}

function losslessPayload(width: number, height: number, alpha = false): Uint8Array {
  const packedHeader = (width - 1)
    | ((height - 1) << 14)
    | (alpha ? (1 << 28) : 0);
  return new Uint8Array([0x2f, ...writeUint32LE(packedHeader), 0x00]);
}

function lossyFrameHeader(width: number, height: number): Uint8Array {
  const encodedWidth = width & 0x3fff;
  const encodedHeight = height & 0x3fff;
  return new Uint8Array([
    0x00, 0x00, 0x00,
    0x9d, 0x01, 0x2a,
    encodedWidth & 0xff, (encodedWidth >>> 8) & 0x3f,
    encodedHeight & 0xff, (encodedHeight >>> 8) & 0x3f,
  ]);
}

export function buildCanonicalWebpSample(): Uint8Array {
  return makeRiff([
    {
      fourcc: 'VP8 ',
      payload: new Uint8Array([
        0x30, 0x01, 0x00, 0x9d, 0x01, 0x2a, 0x01, 0x00,
        0x01, 0x00, 0x0e, 0xc0, 0xfe, 0x25, 0xa4, 0x00,
        0x03, 0x70, 0x00, 0x00, 0x00, 0x00,
      ]),
    },
  ]);
}

export function buildForensicWebpSample(): Uint8Array {
  const extendedHeader = new Uint8Array([
    0x1e, 0x00, 0x00, 0x00,
    ...writeUint24LE(319),
    ...writeUint24LE(199),
  ]);
  const animationFrameHeader = new Uint8Array([
    ...writeUint24LE(0),
    ...writeUint24LE(0),
    ...writeUint24LE(319),
    ...writeUint24LE(199),
    ...writeUint24LE(100),
    0x00,
  ]);
  const nestedFrameChunk = makeChunk({ fourcc: 'VP8 ', payload: lossyFrameHeader(320, 200) });
  const animationFrame = new Uint8Array([
    ...animationFrameHeader,
    ...nestedFrameChunk,
  ]);
  const exif = new Uint8Array(129);
  exif.set(new TextEncoder().encode('Exif\0\0MM\0*\0\0\0\x08'));
  const xmp = new Uint8Array(257);
  xmp.set(new TextEncoder().encode('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>bloated metadata</x:xmpmeta>'));
  const iccProfile = new Uint8Array(90).fill(0x49);

  return makeRiff([
    { fourcc: 'VP8X', payload: extendedHeader },
    { fourcc: 'ICCP', payload: iccProfile },
    { fourcc: 'ALPH', payload: new Uint8Array([0x00, 0x80, 0x00, 0x80, 0x00]) },
    { fourcc: 'VP8 ', payload: lossyFrameHeader(320, 200) },
    { fourcc: 'ANIM', payload: new Uint8Array([0xff, 0xff, 0xff, 0xff, 0x00, 0x00]) },
    { fourcc: 'ANMF', payload: animationFrame },
    { fourcc: 'EXIF', payload: exif },
    { fourcc: 'XMP ', payload: xmp },
    { fourcc: 'VP8L', payload: losslessPayload(1, 1) },
  ], 19);
}

export const webpSamples: SampleFixture[] = [
  {
    id: 'lossy-pixel',
    name: 'Lossy 1 × 1 WebP',
    fileName: 'tiny-lossy.webp',
    description: 'A compact canonical RIFF/WebP specimen with a complete VP8 key-frame payload.',
    build: buildCanonicalWebpSample,
  },
  {
    id: 'extended-forensic',
    name: 'Extended WebP · metadata bloat',
    fileName: 'forensic-mixed.webp',
    description: 'An extended animated container with oversized metadata, alpha, both image codecs, and an overstated RIFF size.',
    build: buildForensicWebpSample,
  },
];
