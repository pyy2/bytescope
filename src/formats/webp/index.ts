import type { FormatPlugin } from '../../core/types';
import { WebpLens } from './Lens';
import { detectWebp, parseWebp } from './parser';
import { webpSamples } from './sample';

export const format: FormatPlugin = {
  id: 'webp',
  name: 'WebP Image',
  extensions: ['webp'],
  tagline: 'RIFF chunk anatomy & lossy / lossless payload X-ray',
  detect: detectWebp,
  parse: parseWebp,
  Lens: WebpLens,
  samples: webpSamples,
};
