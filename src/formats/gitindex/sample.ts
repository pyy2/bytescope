import type { SampleFixture } from '../../core/types';

const encoder = new TextEncoder();

function fromHex(hex: string): number[] {
  return hex.match(/../g)!.map(pair => Number.parseInt(pair, 16));
}

function uint32(value: number): number[] {
  return [value >>> 24, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

interface SampleEntry {
  path: string;
  size: number;
  oid: string;
  stage?: number;
  suffix?: string;
}

function specimen(version: 2 | 4, entries: SampleEntry[], tree: number[], trailer: string) {
  const bytes = [...encoder.encode('DIRC'), ...uint32(version), ...uint32(entries.length)];
  entries.forEach((entry, index) => {
    const start = bytes.length;
    const seconds = 1_700_000_000 + index;
    const stat = [
      seconds, 125_000_000, seconds, 625_000_000, 2049, 1001 + index,
      0o100644, 1000, 1000, entry.size,
    ];
    const name = encoder.encode(entry.path);
    const flags = ((entry.stage ?? 0) << 12) | name.length;
    bytes.push(...stat.flatMap(uint32), ...fromHex(entry.oid), flags >>> 8, flags & 255);
    if (version === 4) {
      // All three conflict entries reuse the entire preceding pathname.
      bytes.push(0, ...encoder.encode(entry.suffix ?? entry.path), 0);
    } else {
      bytes.push(...name, 0);
      while ((bytes.length - start) % 8 !== 0) bytes.push(0);
    }
  });
  bytes.push(...encoder.encode('TREE'), ...uint32(tree.length), ...tree, ...fromHex(trailer));
  return Uint8Array.from(bytes);
}

export const samples: SampleFixture[] = [
  {
    id: 'cached-source-tree',
    name: 'Staged source tree',
    fileName: 'index',
    description: 'Three staged files in a v2 index with cached tree objects for the root and src/.',
    build: () => specimen(2, [
      { path: 'README.md', size: 12, oid: '4f7d4ac3295efeb6b8b1f476db48306c0ac37ddc' },
      { path: 'src/main.ts', size: 23, oid: 'c8d21f3f94028038b018bbaf00d8eea8f47be2ba' },
      { path: 'src/util.ts', size: 23, oid: 'ff96dec1eac4a45d59e5ff4457e1529a5b38a8fa' },
    ], [
      0, ...encoder.encode('3 1\n'), ...fromHex('7af69ba66e09f5140e856d9918a0ce8512022fc2'),
      ...encoder.encode('src\u00002 0\n'), ...fromHex('72c83725a60eb499353a3ea78465d118c8ec0aa0'),
    ], '62e8b2a87b21b721bd414442c4c6a20680308431'),
  },
  {
    id: 'conflict-damaged-trailer',
    name: 'Interrupted merge',
    fileName: 'merge.gitindex',
    description: 'Base, ours and theirs share a v4 path. Both cached trees are invalidated and one checksum bit has flipped.',
    build: () => specimen(4, [
      { path: 'src/main.ts', size: 23, oid: 'c8d21f3f94028038b018bbaf00d8eea8f47be2ba', stage: 1 },
      { path: 'src/main.ts', size: 23, oid: 'f332b11a5803d7859960210b16422a83ae2ec280', stage: 2, suffix: '' },
      { path: 'src/main.ts', size: 23, oid: '45f46ae72e40b2848b4b3c98b8bfc41d15f1cfdc', stage: 3, suffix: '' },
    ], [...encoder.encode('\u0000-1 1\nsrc\u0000-1 0\n')], '7130b61ca45ef4a20fee48cea752409554ebc23d'),
  },
];
