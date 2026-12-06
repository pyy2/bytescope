import type { SampleFixture } from '../../core/types';
import { pageChecksum } from './parser';

const encoder = new TextEncoder();
const mainSerial = 0xa1b2c3d4;
const secondSerial = 0x10203040;
const silence = Uint8Array.of(0xf8, 0xff, 0xfe); // One 20 ms Opus silence packet.

function makePage(
  serial: number, sequence: number, granule: bigint, flags: number,
  laces: number[], payload: Uint8Array,
): Uint8Array {
  const bytes = new Uint8Array(27 + laces.length + payload.length);
  const view = new DataView(bytes.buffer);
  bytes.set(encoder.encode('OggS'));
  bytes[5] = flags;
  view.setBigInt64(6, granule, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  bytes[26] = laces.length;
  bytes.set(laces, 27);
  bytes.set(payload, 27 + laces.length);
  view.setUint32(22, pageChecksum(bytes), true);
  return bytes;
}

function identification(serial: number): Uint8Array {
  const head = new Uint8Array(19);
  head.set(encoder.encode('OpusHead'));
  head[8] = 1; // Version
  head[9] = 1; // Mono
  const view = new DataView(head.buffer);
  view.setUint16(10, 312, true); // Pre-skip in 48 kHz samples
  view.setUint32(12, 48_000, true);
  return makePage(serial, 0, 0n, 2, [head.length], head);
}

function comments(padding = 0): Uint8Array {
  const vendor = encoder.encode('ByteScope');
  const tags = new Uint8Array(16 + vendor.length + padding);
  tags.set(encoder.encode('OpusTags'));
  new DataView(tags.buffer).setUint32(8, vendor.length, true);
  tags.set(vendor, 12);
  return tags;
}

function join(parts: Uint8Array[]): Uint8Array {
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

function buildMono(): Uint8Array {
  const tags = comments();
  return join([
    identification(mainSerial),
    makePage(mainSerial, 1, 0n, 0, [tags.length], tags),
    makePage(mainSerial, 2, 1920n, 4, [3, 3], join([silence, silence])),
  ]);
}

function buildDamagedMux(): Uint8Array {
  const tags = comments();
  const damaged = makePage(secondSerial, 2, 960n, 4, [3], silence);
  damaged[damaged.length - 1] ^= 1;
  // A padded, exactly 255-byte tag packet needs a terminating zero lace.
  return join([
    identification(mainSerial),
    identification(secondSerial),
    makePage(mainSerial, 1, -1n, 0, [255], comments(230)),
    makePage(secondSerial, 1, 0n, 0, [tags.length], tags),
    makePage(mainSerial, 2, 0n, 1, [0], new Uint8Array()),
    damaged,
    makePage(mainSerial, 4, 1920n, 4, [3], silence), // Page 3 is missing.
  ]);
}

export const oggSamples: SampleFixture[] = [
  {
    id: 'mono-opus', name: 'Mono Opus', fileName: 'mono.oga',
    description: 'Three Ogg pages carry a mono Opus header, vendor comments and two silence packets.',
    build: buildMono,
  },
  {
    id: 'damaged-multiplex', name: 'Damaged multiplex', fileName: 'damaged-multiplex.ogg',
    description: 'Two interleaved streams with a split comment packet, a missing page and a damaged audio checksum.',
    build: buildDamagedMux,
  },
];
