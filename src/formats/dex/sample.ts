import type { SampleFixture } from '../../core/types';

function references(): Uint8Array {
  const bytes = new Uint8Array(328);
  const view = new DataView(bytes.buffer);
  const u16 = (at: number, n: number) => view.setUint16(at, n, true);
  const u32 = (at: number, n: number) => view.setUint32(at, n, true);
  bytes.set([100, 101, 120, 10, 48, 51, 53, 0]);
  // Fixed reference digests, independently calculated over this specimen.
  u32(8, 0x2a17230c);
  bytes.set([0xab, 0xd9, 0x06, 0x4c, 0xa6, 0xb1, 0x95, 0xc3, 0x18, 0xfb,
    0x2b, 0x14, 0x37, 0x15, 0xc6, 0xe4, 0x03, 0xbe, 0x15, 0x9a], 12);
  const header = [328, 112, 0x12345678, 0, 0, 216, 6, 112, 3, 136,
    1, 148, 1, 160, 1, 168, 0, 0, 152, 176];
  header.forEach((word, i) => u32(32 + i * 4, word));

  let cursor = 182;
  ['I', 'LExample;', 'V', 'VI', 'count', 'run'].forEach((name, i) => {
    u32(112 + i * 4, cursor);
    bytes[cursor++] = name.length;
    bytes.set(new TextEncoder().encode(name), cursor);
    cursor += name.length + 1;
  });
  [0, 1, 2, 3, 2, 176].forEach((word, i) => u32(136 + i * 4, word));
  u16(160, 1); // LExample;->count:I
  u32(164, 4);
  u16(168, 1); // LExample;->run(I)V
  u32(172, 5);
  u32(176, 1); // type_list with one parameter, type_ids[0]

  const map = [[0, 1, 0], [1, 6, 112], [2, 3, 136], [3, 1, 148],
    [4, 1, 160], [5, 1, 168], [0x1001, 1, 176], [0x2002, 6, 182], [0x1000, 1, 216]];
  u32(216, map.length);
  map.forEach(([kind, count, offset], i) => {
    const at = 220 + i * 12;
    u16(at, kind);
    u32(at + 4, count);
    u32(at + 8, offset);
  });
  return bytes;
}

export const samples: SampleFixture[] = [
  {
    id: 'references', name: 'Dalvik reference tables', fileName: 'references.dex',
    description: 'Follow Example.run(int) and Example.count through five linked ID pools.',
    build: references,
  },
  {
    id: 'damaged-directory', name: 'Patched method directory', fileName: 'damaged.dex',
    description: 'An inflated method count and a dangling field name disagree with the original directory and digests.',
    build() {
      const bytes = references();
      bytes[88] = 255;
      bytes[164] = 127;
      return bytes;
    },
  },
];
