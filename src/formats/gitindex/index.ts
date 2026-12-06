import type { FormatPlugin } from '../../core/types';
import { GitIndexLens } from './Lens';
import { detect, parse } from './parser';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'gitindex',
  name: 'Git Staging Index',
  extensions: ['index', 'gitindex'],
  tagline: 'Inspect staged paths, merge stages, cached trees and the index checksum',
  detect,
  parse,
  Lens: GitIndexLens,
  samples,
};
