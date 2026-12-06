import type { FormatPlugin } from '../../core/types';
import { BmpLens } from './Lens';
import { detectBmp, parseBmp } from './parser';
import { bmpSamples } from './sample';

export const format: FormatPlugin = {
  id: 'bmp',
  name: 'BMP Bitmap',
  extensions: ['bmp'],
  tagline: 'Inspect bitmap headers, scanlines, and the bytes behind each pixel',
  detect: detectBmp,
  parse: parseBmp,
  Lens: BmpLens,
  samples: bmpSamples,
};
