import type { SampleFixture } from '../../core/types';

const encoder = new TextEncoder();

function uint(value: number): number[] {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value % 128) + 128);
    value = Math.floor(value / 128);
  }
  return [...bytes, value];
}

function integer(tag: number, value: number) {
  return [...uint(tag * 8), ...uint(value)];
}

function message(tag: number, ...fields: number[][]) {
  const body = fields.flat();
  return [...uint(tag * 8 + 2), ...uint(body.length), ...body];
}

function string(tag: number, value: string) {
  return message(tag, Array.from(encoder.encode(value)));
}

function vector(tag: number, name: string) {
  const shape = message(2, message(1, integer(1, 2)));
  const tensorType = message(1, integer(1, 1), shape);
  return message(tag, string(1, name), message(2, tensorType));
}

function buildModel(forensic: boolean) {
  // Two float32 bias values, 0.25 and -0.5, encoded little-endian.
  const weights = [0, 0, 128, 62, 0, 0, 0, 191];
  const bias = message(5,
    integer(1, 2), integer(2, 1), string(8, 'bias'),
    message(9, forensic ? weights.slice(0, 4) : weights),
  );
  const add = message(1,
    string(1, 'x'), string(1, 'bias'), string(2, 'z'), string(3, 'offset'), string(4, 'Add'),
  );
  const activation = message(1,
    string(1, 'z'), string(2, 'y'), string(3, 'activation'),
    string(4, forensic ? 'FastRelu' : 'Relu'),
    ...(forensic ? [string(7, 'local.experimental')] : []),
  );
  const graph = message(7, add, activation, string(2, 'biased_relu'), bias, vector(11, 'x'), vector(12, 'y'));
  return Uint8Array.from([
    ...integer(1, 9), ...string(2, 'ByteScope'), ...graph, ...message(8, integer(2, 18)),
    ...(forensic ? message(8, string(1, 'local.experimental'), integer(2, 1)) : []),
  ]);
}

export const onnxSamples: SampleFixture[] = [
  {
    id: 'biased-relu', name: 'Biased ReLU', fileName: 'biased-relu.onnx',
    description: 'Add a learned bias to a two-element float32 vector, then apply ReLU.',
    build: () => buildModel(false),
  },
  {
    id: 'short-bias', name: 'Incomplete bias tensor', fileName: 'short-bias.onnx',
    description: 'A custom activation consumes an Add result whose bias initializer is missing one float.',
    build: () => buildModel(true),
  },
];
