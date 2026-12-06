import type { FormatPlugin } from '../../core/types';
import { TiffLens } from './Lens';
import { detectTiff, parseTiff } from './parser';
import { tiffSamples } from './sample';

export const format: FormatPlugin = {
  id: 'tiff',
  name: 'TIFF Image',
  extensions: ['tif', 'tiff'],
  tagline: 'Trace image directories, EXIF metadata and pixel strips',
  detect: detectTiff,
  parse: parseTiff,
  Lens: TiffLens,
  samples: tiffSamples,
};
