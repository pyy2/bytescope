import type { FormatPlugin } from '../../core/types';
import { detect, parse } from './parser';
import { Lens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'macho',
  name: 'Mach-O Binary',
  extensions: ['dylib', 'macho'],
  tagline: 'Universal slice directory, 64-bit segments and linked libraries',
  detect,
  parse,
  Lens,
  samples,
};
