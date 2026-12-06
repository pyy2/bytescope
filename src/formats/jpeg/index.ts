import type { FormatPlugin } from '../../core/types';
import { JpegLens } from './Lens';
import { parseJpeg, detectJpeg } from './parser';
import { jpegSamples } from './sample';

export const format: FormatPlugin = {
  id: 'jpeg',
  name: 'JPEG Image',
  extensions: ['jpg', 'jpeg'],
  tagline: 'JPEG marker anatomy, quantization tables & EXIF privacy X-ray',
  detect: detectJpeg,
  parse: parseJpeg,
  Lens: JpegLens,
  samples: jpegSamples,
};
