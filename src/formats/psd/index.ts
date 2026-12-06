import type { FormatPlugin } from '../../core/types';
import { PsdLens } from './Lens';
import { detectPsd, parsePsd } from './parser';
import { psdSamples } from './sample';

export const format: FormatPlugin = {
  id: 'psd',
  name: 'Adobe Photoshop PSD',
  extensions: ['psd'],
  tagline: 'Layer bounds, print resources, and planar image data',
  detect: detectPsd,
  parse: parsePsd,
  Lens: PsdLens,
  samples: psdSamples,
};
