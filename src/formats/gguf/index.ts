import type { FormatPlugin } from '../../core/types';
import { GgufLens } from './Lens';
import { detectGguf, parseGguf } from './parser';
import { ggufSamples } from './sample';

export const format: FormatPlugin = {
  id: 'gguf',
  name: 'GGUF LLM Weights',
  extensions: ['gguf'],
  tagline: 'Inspect quantized weight blocks, chat templates, and tensor storage bounds',
  detect: detectGguf,
  parse: parseGguf,
  Lens: GgufLens,
  samples: ggufSamples,
};
