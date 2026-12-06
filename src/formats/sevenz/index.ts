import type { FormatPlugin } from '../../core/types';
import { SevenZLens } from './Lens';
import { detectSevenZ, parseSevenZ } from './parser';
import { sevenZSamples } from './sample';

export const format: FormatPlugin = {
  id: 'sevenz',
  name: '7-Zip Archive',
  extensions: ['7z'],
  tagline: 'Follow the next-header pointer and verify both archive header checksums',
  detect: detectSevenZ,
  parse: parseSevenZ,
  Lens: SevenZLens,
  samples: sevenZSamples,
};
