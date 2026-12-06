import type { SampleFixture } from '../../core/types';

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  const totalLength = parts.reduce((total, part) => total + part.length, 0);
  const output = new Uint8Array(totalLength);
  let offset = 0;
  for (const part of parts) {
    output.set(part, offset);
    offset += part.length;
  }
  return output;
}

function synchsafe(value: number): number[] {
  return [
    (value >> 21) & 0x7f,
    (value >> 14) & 0x7f,
    (value >> 7) & 0x7f,
    value & 0x7f,
  ];
}

function textFrame(id: 'TIT2' | 'TPE1', text: string): Uint8Array {
  const textBytes = new TextEncoder().encode(text);
  const payload = concatBytes(new Uint8Array([0]), textBytes);
  return concatBytes(
    new TextEncoder().encode(id),
    new Uint8Array(synchsafe(payload.length)),
    new Uint8Array([0, 0]),
    payload,
  );
}

function apicFrame(image: Uint8Array, description: string): Uint8Array {
  const descriptionBytes = new TextEncoder().encode(description);
  const payload = concatBytes(
    new Uint8Array([0]),
    new TextEncoder().encode('image/jpeg'),
    new Uint8Array([0, 3]),
    descriptionBytes,
    new Uint8Array([0]),
    image,
  );
  return concatBytes(
    new TextEncoder().encode('APIC'),
    new Uint8Array(synchsafe(payload.length)),
    new Uint8Array([0, 0]),
    payload,
  );
}

function id3v24Tag(frames: Uint8Array[]): Uint8Array {
  const payload = concatBytes(...frames);
  return concatBytes(
    new Uint8Array([0x49, 0x44, 0x33, 4, 0, 0]),
    new Uint8Array(synchsafe(payload.length)),
    payload,
  );
}

function mpegFrame(bitrateIndex: number): Uint8Array {
  const bitrateKbps = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320][bitrateIndex];
  const sampleRate = 44100;
  const frameSize = Math.floor((144 * bitrateKbps * 1000) / sampleRate);
  const frame = new Uint8Array(frameSize);
  frame.set([0xff, 0xfb, (bitrateIndex << 4) | 0x00, 0x64]);
  return frame;
}

export function buildMp3Sample(): Uint8Array {
  const cover = new Uint8Array([0xff, 0xd8, 0xff, 0xd9]);
  const tag = id3v24Tag([
    textFrame('TIT2', 'Night Flight'),
    textFrame('TPE1', 'Aster'),
    apicFrame(cover, 'cover'),
  ]);
  return concatBytes(tag, mpegFrame(9), mpegFrame(11), mpegFrame(7));
}

export function buildMp3ForensicSample(): Uint8Array {
  const oversizedCover = new Uint8Array(32 * 1024);
  oversizedCover.set([0xff, 0xd8, 0xff, 0xe0]);
  const tag = id3v24Tag([
    textFrame('TIT2', 'Archive test'),
    apicFrame(oversizedCover, 'oversized front cover'),
  ]);
  const partialAudioFrame = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0, 0, 0, 0, 0]);
  return concatBytes(tag, partialAudioFrame);
}

export const mp3Samples: SampleFixture[] = [
  {
    id: 'canonical',
    name: 'Night Flight · clean MP3',
    fileName: 'night-flight.mp3',
    description: 'ID3v2.4 title, artist and compact JPEG cover art followed by three valid MPEG-1 Layer III frames.',
    build: buildMp3Sample,
  },
  {
    id: 'forensic-art-bloat',
    name: 'Oversized cover + cut frame',
    fileName: 'archive-test.mp3',
    description: 'An oversized embedded album cover followed by an MPEG frame whose declared audio payload is truncated.',
    build: buildMp3ForensicSample,
  },
];
