import type { SampleFixture } from '../../core/types';

const PAGE_SIZE = 512;
const FRAME_SIZE = 24 + PAGE_SIZE;
const SALTS = [0x10203040, 0xa1b2c3d4];

// Fixed reference values keep the specimens independent of the parser's verifier.
// Each pair covers the WAL header or the next frame in order.
const referenceSums = {
  little: [
    [0x1bfb2323, 0xaf98ad69],
    [0xd3968dfc, 0x7950e73f],
    [0xd1904629, 0x5ac7304a],
    [0xe1c6eb0f, 0xf5dc4885],
  ],
  big: [
    [0x2624fb1e, 0x6eb098b2],
    [0x3bcc17c9, 0x025d2208],
    [0x1de53a0f, 0x8edc18d7],
    [0x15bc540b, 0x7a2188c5],
  ],
};

function buildLedger(order: keyof typeof referenceSums): Uint8Array {
  // Pages 2 and 3 are table leaves in an existing three-page database.
  const changes = [
    { page: 2, commitSize: 0, text: 'draft' },
    { page: 3, commitSize: 3, text: 'logged' },
    { page: 2, commitSize: 3, text: 'ready' },
  ];
  const bytes = new Uint8Array(32 + changes.length * FRAME_SIZE);
  const view = new DataView(bytes.buffer);
  const sums = referenceSums[order];
  const magic = order === 'little' ? 0x377f0682 : 0x377f0683;

  function writeWords(start: number, values: number[]) {
    values.forEach((value, index) => view.setUint32(start + index * 4, value));
  }

  writeWords(0, [magic, 3007000, PAGE_SIZE, 7, ...SALTS, ...sums[0]]);
  changes.forEach(({ page, commitSize, text }, index) => {
    const frame = 32 + index * FRAME_SIZE;
    writeWords(frame, [page, commitSize, ...SALTS, ...sums[index + 1]]);

    // A table leaf with one cell: rowid 1, one UTF-8 text column.
    const payload = new TextEncoder().encode(text);
    const cell = PAGE_SIZE - 4 - payload.length;
    const start = frame + 24;
    bytes[start] = 0x0d;
    view.setUint16(start + 3, 1);
    view.setUint16(start + 5, cell);
    view.setUint16(start + 8, cell);
    bytes.set([2 + payload.length, 1, 2, 13 + 2 * payload.length], start + cell);
    bytes.set(payload, start + cell + 4);
  });
  return bytes;
}

export const walSamples: SampleFixture[] = [
  {
    id: 'ledger-commits',
    name: 'Ledger · two commits',
    fileName: 'ledger.sqlite-wal',
    description: 'Two transactions update a ledger and its audit table. The second revisits page 2.',
    build: () => buildLedger('little'),
  },
  {
    id: 'ledger-damaged',
    name: 'Ledger · damaged final write',
    fileName: 'damaged.wal',
    description: 'A big-endian checksum chain preserves the first commit. One changed byte breaks the final page image.',
    build: () => {
      const bytes = buildLedger('big');
      bytes[bytes.length - 1] ^= 1;
      return bytes;
    },
  },
];
