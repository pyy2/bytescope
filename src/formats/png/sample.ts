import type { SampleFixture } from '../../core/types';
import { crc32, signature } from './parser';

function word(value: number) {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

function chunk(type: string, payload: number[], damageCrc = false) {
  const body = Uint8Array.from([...type].map(c => c.charCodeAt(0)).concat(payload));
  const sum = crc32(body, 0, body.length);
  return [...word(payload.length), ...body, ...word(damageCrc ? sum ^ 1 : sum)];
}

export function buildPngSample(): Uint8Array {
  return Uint8Array.from([
    ...signature,
    ...chunk('IHDR', [...word(1), ...word(1), 8, 6, 0, 0, 0]),
    // zlib stream for filter byte 0 and one opaque blue pixel.
    ...chunk('IDAT', [120, 156, 99, 80, 104, 120, 240, 31, 0, 4, 196, 2, 128]),
    ...chunk('IEND', []),
  ]);
}

export function buildPngForensicSample(): Uint8Array {
  const utf8 = (s: string) => [...new TextEncoder().encode(s)];
  return Uint8Array.from([
    ...signature,
    ...chunk('IHDR', [...word(4), ...word(1), 2, 3, 0, 0, 0]),
    ...chunk('PLTE', [22, 32, 64, 44, 150, 142, 226, 158, 60, 244, 230, 200]),
    ...chunk('tEXt', utf8('Author\0retouch@example.test')),
    ...chunk('iTXt', utf8('Title\0\0\0fr\0Titre\0Épreuve')),
    // Four packed indices (00 01 10 11), with the zlib header split across IDATs.
    ...chunk('IDAT', [120]),
    ...chunk('IDAT', [156, 99, 144, 6, 0, 0, 29, 0, 28], true),
    ...chunk('IEND', []),
    80, 75, 5, 6, ...Array(18).fill(0), // Empty ZIP end-of-central-directory record.
  ]);
}

export const pngSamples: SampleFixture[] = [
  { id: 'png-clean', name: '1×1 RGBA PNG', fileName: 'pixel.png',
    description: 'One opaque blue pixel with a complete zlib stream and verified chunk CRCs.', build: buildPngSample },
  { id: 'png-forensic', name: 'Indexed proof with appended ZIP', fileName: 'evidence.png',
    description: 'Four palette entries, an author email, a French title, and a damaged IDAT checksum.', build: buildPngForensicSample },
];
