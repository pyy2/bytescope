import type { FormatPlugin } from '../../core/types';
import { FitsLens } from './Lens';
import { detectFits, parseFits } from './parser';
import { fitsSamples } from './sample';

export const format: FormatPlugin = {
  id: 'fits',
  name: 'NASA FITS Data',
  extensions: ['fits', 'fit', 'fts'],
  tagline: 'Primary HDU header cards and detector image',
  detect: detectFits,
  parse: parseFits,
  Lens: FitsLens,
  samples: fitsSamples,
};
