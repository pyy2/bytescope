import type { SampleFixture } from '../../core/types';

function writeId(bytes: Uint8Array, offset: number, id: string): void {
  for (let index = 0; index < 4; index++) bytes[offset + index] = id.charCodeAt(index) || 0;
}

function writeU16(bytes: Uint8Array, offset: number, value: number): void {
  new DataView(bytes.buffer).setUint16(offset, value, true);
}

function writeU32(bytes: Uint8Array, offset: number, value: number): void {
  new DataView(bytes.buffer).setUint32(offset, value, true);
}

function makeChunk(id: string, payload: Uint8Array): Uint8Array {
  const paddedLength = payload.length + (payload.length % 2);
  const chunk = new Uint8Array(8 + paddedLength);
  writeId(chunk, 0, id);
  writeU32(chunk, 4, payload.length);
  chunk.set(payload, 8);
  return chunk;
}

function concatenate(parts: Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function makePcmFormatChunk(): Uint8Array {
  const payload = new Uint8Array(16);
  writeU16(payload, 0, 1);
  writeU16(payload, 2, 2);
  writeU32(payload, 4, 8000);
  writeU32(payload, 8, 32000);
  writeU16(payload, 12, 4);
  writeU16(payload, 14, 16);
  return makeChunk('fmt ', payload);
}

function makeInfoListChunk(): Uint8Array {
  const encoder = new TextEncoder();
  const value = encoder.encode('Tone 440 Hz\0');
  const infoEntry = new Uint8Array(8 + value.length);
  writeId(infoEntry, 0, 'INAM');
  writeU32(infoEntry, 4, value.length);
  infoEntry.set(value, 8);

  const payload = new Uint8Array(4 + infoEntry.length);
  writeId(payload, 0, 'INFO');
  payload.set(infoEntry, 4);
  return makeChunk('LIST', payload);
}

function makeAudioDataChunk(): Uint8Array {
  const frameValues = [
    0, 0,
    12539, 6393,
    23170, 12539,
    30273, 18204,
    32767, 23170,
    30273, 27245,
    23170, 30273,
    12539, 32137,
    0, 32767,
    -12539, 32137,
    -23170, 30273,
    -30273, 27245,
    -32768, 23170,
    -30273, 18204,
    -23170, 12539,
    -12539, 6393,
  ];
  const payload = new Uint8Array(frameValues.length * 2);
  const view = new DataView(payload.buffer);
  frameValues.forEach((value, index) => view.setInt16(index * 2, value, true));
  return makeChunk('data', payload);
}

export function buildWavSample(): Uint8Array {
  const chunks = [makePcmFormatChunk(), makeInfoListChunk(), makeAudioDataChunk()];
  const riffBody = concatenate([new TextEncoder().encode('WAVE'), ...chunks]);
  const bytes = new Uint8Array(8 + riffBody.length);
  writeId(bytes, 0, 'RIFF');
  writeU32(bytes, 4, riffBody.length);
  bytes.set(riffBody, 8);
  return bytes;
}

export function buildWavForensicSample(): Uint8Array {
  const bytes = buildWavSample();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // The file advertises audio beyond EOF and an alignment too small for stereo 16-bit PCM.
  view.setUint32(4, bytes.length - 8 + 64, true);
  view.setUint16(32, 2, true);
  return bytes;
}

export const wavSamples: SampleFixture[] = [
  {
    id: 'stereo-tone',
    name: 'Stereo 440 Hz tone',
    fileName: 'stereo-tone.wav',
    description: 'Healthy stereo 16-bit PCM at 8 kHz with a LIST/INFO title and a short two-channel waveform.',
    build: buildWavSample,
  },
  {
    id: 'forensic-riff',
    name: 'Forensic RIFF mismatch',
    fileName: 'forensic-riff.wav',
    description: 'A plausible stereo recording whose RIFF length runs past EOF and whose block alignment contradicts its channel layout.',
    build: buildWavForensicSample,
  },
];
