import type { FormatPlugin } from '../../core/types';
import { NpyLens } from './Lens';
import { detectNpy, parseNpy } from './parser';
import { npySamples } from './sample';

export const format: FormatPlugin = {
  id: 'npy',
  name: 'NumPy Array',
  extensions: ['npy'],
  tagline: 'Tensor storage, dtype layout and embedded pickle disassembly',
  detect: detectNpy,
  parse: parseNpy,
  Lens: NpyLens,
  samples: npySamples,
};
