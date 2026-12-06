import type { FormatPlugin } from '../../core/types';
import { GlbLens } from './Lens';
import { detectGlb, parseGlb } from './parser';
import { glbSamples } from './sample';

export const format: FormatPlugin = {
  id: 'glb',
  name: 'glTF 2.0 Binary',
  extensions: ['glb'],
  tagline: 'Inspect scene metadata and trace mesh and texture bytes through the binary buffer',
  detect: detectGlb,
  parse: parseGlb,
  Lens: GlbLens,
  samples: glbSamples,
};
