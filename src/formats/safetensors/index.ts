import type { FormatPlugin } from '../../core/types';
import { SafeTensorsLens } from './Lens';
import { detectSafeTensors, parseSafeTensors } from './parser';
import { safeTensorsSamples } from './sample';

export const format: FormatPlugin = {
  id: 'safetensors',
  name: 'SafeTensors Model',
  extensions: ['safetensors'],
  tagline: 'Map tensor storage, decode weights, and audit model metadata and unclaimed bytes.',
  detect: detectSafeTensors,
  parse: parseSafeTensors,
  Lens: SafeTensorsLens,
  samples: safeTensorsSamples,
};
