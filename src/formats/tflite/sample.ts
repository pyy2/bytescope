import type { SampleFixture } from '../../core/types';

// Allocate objects in file order. Each table/vector reference is relative to its own word.
function buildModel(forensic: boolean): Uint8Array {
  const bytes = new Uint8Array(1024);
  const view = new DataView(bytes.buffer);
  bytes.set([0x54, 0x46, 0x4c, 0x33], 4);
  let cursor = 8;

  function allocate(length: number, alignment: number): number {
    const at = Math.ceil(cursor / alignment) * alignment;
    cursor = at + length;
    return at;
  }

  function point(ref: number, target: number) {
    view.setUint32(ref, target - ref, true);
  }

  function table(ref: number, fields: number[], size: number) {
    const vsize = 4 + 2 * fields.length;
    const vt = allocate(vsize, 2);
    const body = allocate(size, 4);
    view.setUint16(vt, vsize, true);
    view.setUint16(vt + 2, size, true);
    fields.forEach((offset, i) => view.setUint16(vt + 4 + i * 2, offset, true));
    view.setInt32(body, body - vt, true);
    point(ref, body);
    return body;
  }

  function words(ref: number, values: number[]) {
    const vector = allocate(4 + values.length * 4, 4);
    point(ref, vector);
    view.setUint32(vector, values.length, true);
    values.forEach((value, i) => view.setInt32(vector + 4 + i * 4, value, true));
    return vector + 4;
  }

  function string(ref: number, value: string) {
    const text = new TextEncoder().encode(value);
    const start = allocate(5 + text.length, 4);
    point(ref, start);
    view.setUint32(start, text.length, true);
    bytes.set(text, start + 4);
  }

  const model = table(0, [4, 8, 12, 16, 20], 24);
  view.setUint32(model + 4, 3, true);
  const codes = words(model + 8, [0, 0]);
  const graphs = words(model + 12, [0]);
  string(model + 16, 'Rectified bias');
  const buffers = words(model + 20, [0, 0]);

  table(codes, [], 4); // ADD and operator version 1 are schema defaults.
  const nextCode = forensic ? 32 : 19;
  const activation = table(codes + 4, [4, forensic ? 8 : 0, 0, 12], 16);
  view.setInt8(activation + 4, nextCode);
  view.setInt32(activation + 12, nextCode, true);
  if (forensic) string(activation + 8, 'FlexIdentity');

  const graph = table(graphs, [4, 8, 12, 16, 20], 24);
  const tensors = words(graph + 4, [0, 0, 0, 0]);
  words(graph + 8, [0]);
  words(graph + 12, [3]);
  const operators = words(graph + 16, [0, 0]);
  string(graph + 20, 'main');

  ['signal', 'bias', 'shifted', 'output'].forEach((name, index) => {
    const tensor = table(tensors + index * 4, [4, 0, index === 1 ? 8 : 0, 12], 16);
    words(tensor + 4, [1]);
    if (index === 1) view.setUint32(tensor + 8, 1, true);
    string(tensor + 12, name);
  });

  const add = table(operators, [0, 4, 8, 12, 16], 20);
  words(add + 4, [0, 1]);
  words(add + 8, [2]);
  view.setUint8(add + 12, 11); // BuiltinOptions.AddOptions
  table(add + 16, [], 4); // No fused activation.
  const relu = table(operators + 4, [4, 8, 12], 16);
  view.setUint32(relu + 4, 1, true);
  words(relu + 8, [2]);
  words(relu + 12, [3]);

  table(buffers, [], 4);
  const bias = table(buffers + 4, [4], 8);
  const payload = Math.ceil((cursor + 4) / 16) * 16;
  point(bias + 4, payload - 4);
  view.setUint32(payload - 4, 4, true);
  view.setFloat32(payload, 0.25, true);
  return bytes.slice(0, payload + (forensic ? 2 : 4));
}

export const tfliteSamples: SampleFixture[] = [
  {
    id: 'rectified-bias',
    name: 'Rectified bias',
    fileName: 'rectified-bias.tflite',
    description: 'A FLOAT32 signal passes through ADD with a stored bias of 0.25, then RELU.',
    build: () => buildModel(false),
  },
  {
    id: 'partial-delegate-model',
    name: 'Partial delegate model',
    fileName: 'partial-delegate.tflite',
    description: 'A FlexIdentity declaration and a truncated constant buffer in a recovered model.',
    build: () => buildModel(true),
  },
];
