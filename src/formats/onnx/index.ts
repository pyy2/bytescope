import type { FormatPlugin } from '../../core/types';
import { OnnxLens } from './Lens';
import { detectOnnx, parseOnnx } from './parser';
import { onnxSamples } from './sample';

export const format: FormatPlugin = {
  id: 'onnx',
  name: 'ONNX Model',
  extensions: ['onnx'],
  tagline: 'Computation graph, tensor storage, and external-data inspection',
  detect: detectOnnx,
  parse: parseOnnx,
  Lens: OnnxLens,
  samples: onnxSamples,
};
