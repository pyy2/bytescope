import type { FormatPlugin } from '../../core/types';
import { AvifLens } from './Lens';
import { detectAvif, parseAvif } from './parser';
import { avifSamples } from './sample';

export const format: FormatPlugin = {
  id: 'avif',
  name: 'AVIF / HEIF Image',
  extensions: ['avif', 'heic'],
  tagline: 'Trace image items from their HEIF properties to their encoded bytes',
  detect: detectAvif,
  parse: parseAvif,
  Lens: AvifLens,
  samples: avifSamples,
};
