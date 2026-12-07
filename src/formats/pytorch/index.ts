import type { FormatPlugin } from '../../core/types';
import { PytorchLens } from './Lens';
import { detectPytorch, parsePytorch } from './parser';
import { pytorchSamples } from './sample';

export const format: FormatPlugin = {
  id: 'pytorch',
  name: 'PyTorch Checkpoint',
  extensions: ['pt', 'pth', 'ckpt'],
  tagline: 'Trace tensor storage and pickle instructions to their archive bytes',
  detect: detectPytorch,
  parse: parsePytorch,
  Lens: PytorchLens,
  samples: pytorchSamples,
};
