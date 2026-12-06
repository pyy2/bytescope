import type { SampleFixture } from '../../core/types';
import { crc32 } from '../png/parser';
import { signature } from './parser';

const payload = new TextEncoder().encode('ByteScope\n');

function digest(bytes: Uint8Array): Uint8Array {
  const word = new Uint8Array(4);
  new DataView(word.buffer).setUint32(0, crc32(bytes, 0, bytes.length), true);
  return word;
}

function fileHeader(): Uint8Array {
  const name = Array.from('notes.txt\0', char => [char.charCodeAt(0), 0]).flat();
  return Uint8Array.of(
    0x01, 0x04,                              // Header → MainStreamsInfo
    0x06, 0, 1, 0x09, payload.length, 0,     // One packed stream at +0
    0x07, 0x0b, 1, 0, 1, 1, 0,              // One folder with a Copy coder
    0x0c, payload.length, 0x0a, 1, ...digest(payload), 0,
    0x08, 0,                                // One default substream for the file
    0,                                      // End MainStreamsInfo
    0x05, 1, 0x11, name.length + 1, 0, ...name, 0, 0,
  );
}

function archive(packed: Uint8Array, next: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(32 + packed.length + next.length);
  const view = new DataView(bytes.buffer);
  bytes.set(signature);
  bytes[7] = 4;
  view.setBigUint64(12, BigInt(packed.length), true);
  view.setBigUint64(20, BigInt(next.length), true);
  bytes.set(digest(next), 28);
  view.setUint32(8, crc32(bytes, 12, 32), true);
  bytes.set(packed, 32);
  bytes.set(next, 32 + packed.length);
  return bytes;
}

function encodedNotebook(): Uint8Array {
  const header = fileHeader();
  // A single uncompressed LZMA2 chunk with dictionary reset, followed by EOS.
  const chunk = Uint8Array.of(1, 0, header.length - 1, ...header, 0);
  const descriptor = Uint8Array.of(
    0x17, 0x06, payload.length, 1, 0x09, chunk.length, 0,
    0x07, 0x0b, 1, 0, 1, 0x21, 0x21, 1, 0, // LZMA2, one dictionary property
    0x0c, header.length, 0x0a, 1, ...digest(header), 0, 0,
  );
  return archive(Uint8Array.of(...payload, ...chunk), descriptor);
}

function alteredNotebook(): Uint8Array {
  const original = archive(payload, fileHeader());
  const bytes = Uint8Array.of(...original, ...new TextEncoder().encode('review copy\n'));
  // Change the first UTF-16LE filename character after its checksum was written.
  const firstNameByte = original.length - 2 - 'notes.txt\0'.length * 2;
  bytes[firstNameByte] = 0x4e;
  return bytes;
}

export const sevenZSamples: SampleFixture[] = [
  {
    id: 'encoded-notebook',
    name: 'Encoded notebook',
    fileName: 'notebook.7z',
    description: 'One text file with an LZMA2-encoded directory. Follow the offset to its stream descriptor.',
    build: encodedNotebook,
  },
  {
    id: 'altered-notebook',
    name: 'Altered directory',
    fileName: 'review-copy.7z',
    description: 'A filename edit breaks the plain directory checksum. A review note follows the archive.',
    build: alteredNotebook,
  },
];
