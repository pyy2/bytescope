import type { FormatPlugin } from '../../core/types';
import { SafeTensorsLens } from './Lens';
import { detectSafeTensors, parseSafeTensors } from './parser';
import { safeTensorsSamples } from './sample';

export const format: FormatPlugin = {
  id: 'safetensors',
  name: 'SafeTensors Model',
  extensions: ['safetensors'],
  tagline: 'Trace tensor declarations to their bytes and inspect buffer coverage.',
  detect: detectSafeTensors,
  parse: parseSafeTensors,
  Lens: SafeTensorsLens,
  samples: safeTensorsSamples,
};
