import type { FormatPlugin } from '../../core/types';
import { detectTtf, parseTtf } from './parser';
import { TtfLens } from './Lens';
import { ttfSamples } from './sample';

export const format: FormatPlugin = {
  id: 'ttf',
  name: 'TrueType Font',
  extensions: ['ttf', 'otf'],
  tagline: 'SFNT table directory & glyph contour geometry X-ray',
  detect: detectTtf,
  parse: parseTtf,
  Lens: TtfLens,
  samples: ttfSamples,
};
