import type { SampleFixture } from '../../core/types';

function buildModel(header: object, payloadLength: number) {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const headerSize = Math.ceil(json.length / 8) * 8;
  const bytes = new Uint8Array(8 + headerSize + payloadLength);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(headerSize), true);
  bytes.set(json, 8);
  bytes.fill(0x20, 8 + json.length, 8 + headerSize);
  return { bytes, payload: new DataView(bytes.buffer, 8 + headerSize) };
}

function buildLinearLayer() {
  const { bytes, payload } = buildModel({
    __metadata__: { format: 'pt', layer: 'linear' },
    'linear.weight': { dtype: 'F32', shape: [2, 3], data_offsets: [0, 24] },
    'linear.bias': { dtype: 'F32', shape: [2], data_offsets: [24, 32] },
  }, 32);
  [0.5, -1, 0.25, 1.5, 0, -0.75, 0.125, -0.25].forEach((weight, i) => {
    payload.setFloat32(i * 4, weight, true);
  });
  return bytes;
}

function buildDamagedLayer() {
  const { bytes, payload } = buildModel({
    __metadata__: { format: 'pt', auto_map: '{"AutoModel":"modeling_custom.LinearModel"}' },
    'linear.weight': { dtype: 'F32', shape: [2, 3], data_offsets: [0, 24] },
    'linear.bias': { dtype: 'F32', shape: [2], data_offsets: [20, 28] },
    'output.scale': { dtype: 'F32', shape: [], data_offsets: [36, 40] },
  }, 38);
  [0.5, -1, 0.25, 1.5, 0, -0.75, -0.25].forEach((weight, i) => {
    payload.setFloat32(i * 4, weight, true);
  });
  // Inert prefix bytes, embedded away from the start of the gap.
  payload.setUint32(29, 0x7f454c46, false);
  payload.setUint16(34, 0x8004, false);
  return bytes;
}

export const safeTensorsSamples: SampleFixture[] = [
  {
    id: 'linear-layer',
    name: 'Linear layer',
    fileName: 'linear.safetensors',
    description: 'A two-output linear layer with six weights and two biases packed into 32 bytes.',
    build: buildLinearLayer,
  },
  {
    id: 'damaged-layer',
    name: 'Damaged checkpoint',
    fileName: 'damaged.safetensors',
    description: 'An aliased bias, truncated scale, and custom-code metadata. An eight-byte gap contains ELF and pickle prefixes.',
    build: buildDamagedLayer,
  },
  {
    id: 'oversized-header',
    name: 'Oversized header declaration',
    fileName: 'oversized.safetensors',
    description: 'An eight-byte prefix requests a 4 GiB JSON header.',
    build: () => Uint8Array.of(0, 0, 0, 0, 1, 0, 0, 0),
  },
];
