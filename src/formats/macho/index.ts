import type { FormatPlugin } from '../../core/types';
import { detect, parse } from './parser';
import { Lens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'macho',
  name: 'Mach-O Binary',
  extensions: ['dylib', 'macho'],
  tagline: 'Architecture slices, segments and dynamic libraries',
  detect, parse, Lens, samples,
};
