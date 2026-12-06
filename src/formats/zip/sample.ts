import type { SampleFixture } from '../../core/types';

function buildNote() {
  return new Uint8Array([
    80, 75, 3, 4, 20, 0, 0, 0, 0, 0, 0, 0, 33, 0, 156, 106,
    202, 227, 11, 0, 0, 0, 11, 0, 0, 0, 8, 0, 0, 0, 110, 111,
    116, 101, 46, 116, 120, 116, 72, 101, 108, 108, 111, 32, 90, 73, 80, 33,
    10, 80, 75, 1, 2, 20, 3, 20, 0, 0, 0, 0, 0, 0, 0, 33,
    0, 156, 106, 202, 227, 11, 0, 0, 0, 11, 0, 0, 0, 8, 0, 0,
    0, 0, 0, 0, 0, 0, 0, 0, 0, 128, 1, 0, 0, 0, 0, 110,
    111, 116, 101, 46, 116, 120, 116, 80, 75, 5, 6, 0, 0, 0, 0, 1,
    0, 1, 0, 54, 0, 0, 0, 49, 0, 0, 0, 0, 0,
  ]);
}

function buildWrappedNote() {
  const archive = buildNote();
  const prefix = new TextEncoder().encode('Archived message\n');
  const result = new Uint8Array(prefix.length + archive.length + 4);
  result.set(prefix);
  result.set(archive, prefix.length);
  result.set([0xde, 0xad, 0xbe, 0xef], prefix.length + archive.length);
  return result;
}

export const samples: SampleFixture[] = [
  {
    id: 'note', name: 'Archived note', fileName: 'note.zip',
    description: 'A single stored text file and its directory entry.', build: buildNote,
  },
  {
    id: 'wrapped', name: 'Wrapped note', fileName: 'wrapped.zip',
    description: 'An embedded archive with a text prefix and an unexplained trailer.',
    build: buildWrappedNote,
  },
];
