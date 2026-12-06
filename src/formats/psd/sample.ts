import type { SampleFixture } from '../../core/types';

const word = (n: number) => [(n >>> 8) & 255, n & 255];
const long = (n: number) => [...word(n >>> 16), ...word(n)];
const ascii = (s: string) => Array.from(s, ch => ch.charCodeAt(0));
const block = (data: number[]) => [...long(data.length), ...data];

function pascal(name: string, alignment: number) {
  const bytes = [name.length, ...ascii(name)];
  while (bytes.length % alignment) bytes.push(0);
  return bytes;
}

function resource(id: number, name: string, payload: number[]) {
  const record = [...ascii('8BIM'), ...word(id), ...pascal(name, 2), ...block(payload)];
  if (payload.length % 2) record.push(0);
  return record;
}

interface Patch {
  name: string;
  left: number;
  top: number;
  width: number;
  height: number;
  rgb: number[];
}

function layer(patch: Patch) {
  const pixels = patch.width * patch.height;
  const record = [
    ...long(patch.top), ...long(patch.left), ...long(patch.top + patch.height),
    ...long(patch.left + patch.width), ...word(3),
  ];
  const channels: number[] = [];
  for (const [id, color] of patch.rgb.entries()) {
    record.push(...word(id), ...long(2 + pixels));
    channels.push(...word(0), ...Array<number>(pixels).fill(color));
  }
  record.push(...ascii('8BIMnorm'), 255, 0, 0, 0,
    ...block([...long(0), ...long(0), ...pascal(patch.name, 4)]));
  return { record, channels };
}

function buildProof(damaged: boolean): Uint8Array {
  const paper = { name: 'Lagoon', left: 0, top: 0, width: 8, height: 6, rgb: [27, 110, 122] };
  const ink = { name: 'Signal', left: 2, top: 1, width: 4, height: 2, rgb: [240, 172, 52] };
  const layers = [layer(paper), layer(ink)];
  const info = [
    ...word(layers.length), ...layers.flatMap(l => l.record), ...layers.flatMap(l => l.channels),
  ];
  if (info.length % 2) info.push(0);

  // Each PackBits row uses one solid run, or three runs across the overprinted stripe.
  const lengths: number[] = [];
  const packed: number[] = [];
  for (const [channel, ground] of paper.rgb.entries()) {
    for (let y = 0; y < paper.height; y++) {
      const row = y >= ink.top && y < ink.top + ink.height
        ? [255, ground, 253, ink.rgb[channel], 255, ground]
        : [249, ground];
      lengths.push(...word(row.length));
      packed.push(...row);
    }
  }
  const resolution = [...long(300 * 65536), ...word(1), ...word(1)];
  const res = resource(0x03ed, '', [...resolution, ...resolution]);
  const copyright = resource(0x040a, 'Proof', [1]);
  if (damaged) {
    // Simulate a damaged high byte in ResolutionInfo's payload length.
    res[8] = 1;
    packed.length -= 5;
  }
  return Uint8Array.from([
    ...ascii('8BPS'), ...word(1), 0, 0, 0, 0, 0, 0, ...word(3),
    ...long(paper.height), ...long(paper.width), ...word(8), ...word(3),
    ...block([]), ...block([...res, ...copyright]), ...block([...block(info), ...long(0)]),
    ...word(1), ...lengths, ...packed,
  ]);
}

export const psdSamples: SampleFixture[] = [
  {
    id: 'print-proof', name: 'Two-color print proof', fileName: 'signal-proof.psd',
    description: 'Two RGB layers, 300 ppi print metadata, and a PackBits composite.',
    build: () => buildProof(false),
  },
  {
    id: 'damaged-proof', name: 'Damaged print proof', fileName: 'signal-recovered.psd',
    description: 'A corrupt resource length and missing composite bytes surround two intact layer records.',
    build: () => buildProof(true),
  },
];
