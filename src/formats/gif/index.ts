import type { FormatPlugin } from '../../core/types';
import { GifLens } from './Lens';
import { parseGif, detectGif } from './parser';
import { gifSamples } from './sample';

export const format: FormatPlugin = {
  id: 'gif',
  name: 'GIF Animation',
  extensions: ['gif'],
  tagline: 'Logical screen, palette swatches, frame timing & LZW block X-ray',
  detect: detectGif,
  parse: parseGif,
  Lens: GifLens,
  samples: gifSamples,
};
