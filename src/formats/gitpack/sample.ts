import type { SampleFixture } from '../../core/types';

// A commit pointing to a tree containing note.txt, its blob, and an
// offset delta that appends a newline to the blob.
const snapshot = [
  '5041434b0000000200000004',
  '9f08789c8dca410ac3201046e1bda7987da018456d2084ac0a3d86197e5b21c660a6d0e3d723f4adbec59306109c0b69da028cb7c6276697ece49ddd5288305d773f8eacad8a1f79d746cfe33ac1d235e715df58ce1db7da5e0b691a744f712d258be09f573d72bb848e2a503f681e2c9e',
  'a402789c33343030333151c8cb2f49d52ba9286110b29f237de282b98cdca1fabce4f0edac6b97be5c0c00d22c0da8',
  'b601789cf348cdc9c957482bcacf5570aa2c490d4ece2f4855e402005be307a2',
  '6620789c13139f20c6c80500038b00df',
  'a325c9c96c3d901f81764053fc6f759d676b9260',
].join('');

function buildSnapshot() {
  return Uint8Array.from(snapshot.match(/../g)!, pair => parseInt(pair, 16));
}

export const samples: SampleFixture[] = [
  {
    id: 'snapshot', name: 'Single-file snapshot', fileName: 'snapshot.pack',
    description: 'Follow a commit, its tree, a text blob and a delta based on that blob.',
    build: buildSnapshot,
  },
  {
    id: 'broken-base', name: 'Misaligned delta base', fileName: 'broken-base.pack',
    description: 'A one-byte change redirects the delta into the blob header and breaks the pack checksum.',
    build: () => {
      const bytes = buildSnapshot();
      bytes[205]--; // Now targets byte 173, the second byte of the blob header.
      return bytes;
    },
  },
];
