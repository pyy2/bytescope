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
    'linear.weight': { dtype: 'F32', shape: [2, 3], data_offsets: [0, 24] },
    'linear.bias': { dtype: 'F32', shape: [2], data_offsets: [20, 28] },
    'output.scale': { dtype: 'F32', shape: [], data_offsets: [32, 36] },
  }, 34);
  [0.5, -1, 0.25, 1.5, 0, -0.75, -0.25].forEach((weight, i) => {
    payload.setFloat32(i * 4, weight, true);
  });
  payload.setUint32(28, 0xdeadbeef, true);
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
    description: 'The bias aliases a weight. Four bytes are unclaimed and the final scale is truncated.',
    build: buildDamagedLayer,
  },
];
