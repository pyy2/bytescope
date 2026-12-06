import type { SampleFixture } from '../../core/types';

function triangle(extraBytes = 0): Uint8Array {
  const scene = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0 }],
    meshes: [{ name: 'Triangle', primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteLength: 36, target: 34962 },
      { buffer: 0, byteOffset: 36, byteLength: 6, target: 34963 },
    ],
    buffers: [{ byteLength: 42 }],
  };
  const json = new TextEncoder().encode(JSON.stringify(scene));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const binHeader = 20 + jsonLength;
  const binLength = 44 + extraBytes;
  const bytes = new Uint8Array(binHeader + 8 + binLength);
  const view = new DataView(bytes.buffer);
  bytes.set([0x67, 0x6c, 0x54, 0x46]);
  view.setUint32(4, 2, true);
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  bytes.set(json, 20);
  bytes.fill(0x20, 20 + json.length, binHeader);
  view.setUint32(binHeader, binLength, true);
  view.setUint32(binHeader + 4, 0x004e4942, true);
  const start = binHeader + 8;
  [0, 0, 0, 1, 0, 0, 0, 1, 0].forEach((v, i) => view.setFloat32(start + i * 4, v, true));
  [0, 1, 2].forEach((v, i) => view.setUint16(start + 36 + i * 2, v, true));
  bytes.fill(0xcd, start + 44);
  return bytes;
}

export const glbSamples: SampleFixture[] = [
  {
    id: 'indexed-triangle',
    name: 'Indexed triangle',
    fileName: 'triangle.glb',
    description: 'Three float32 positions, three uint16 indices and two alignment bytes.',
    build: () => triangle(),
  },
  {
    id: 'oversized-bin',
    name: 'Oversized triangle export',
    fileName: 'oversized.glb',
    description: 'An exporter packed 1 KiB of stale data after the aligned triangle buffer.',
    build: () => triangle(1024),
  },
];
