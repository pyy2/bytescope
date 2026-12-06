import type { FormatPlugin } from '../../core/types';
import { Woff2Lens } from './Lens';
import { detectWoff2, parseWoff2 } from './parser';
import { woff2Samples } from './sample';

export const format: FormatPlugin = {
  id: 'woff2',
  name: 'WOFF2 Web Font',
  extensions: ['woff2'],
  tagline: 'Inspect font table flags, variable-length sizes and Brotli compression.',
  detect: detectWoff2,
  parse: parseWoff2,
  Lens: Woff2Lens,
  samples: woff2Samples,
};
