import type { FormatPlugin } from '../../core/types';
import { GgufLens } from './Lens';
import { detectGguf, parseGguf } from './parser';
import { ggufSamples } from './sample';

export const format: FormatPlugin = {
  id: 'gguf',
  name: 'GGUF LLM Weights',
  extensions: ['gguf'],
  tagline: 'Model metadata, quantized tensor blocks, and aligned weight storage',
  detect: detectGguf,
  parse: parseGguf,
  Lens: GgufLens,
  samples: ggufSamples,
};
