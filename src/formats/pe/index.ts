import type { FormatPlugin } from '../../core/types';
import { detectPE, parsePE } from './parser';
import { Lens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'pe',
  name: 'PE / Windows EXE',
  extensions: ['exe', 'dll'],
  tagline: 'Trace DOS and Windows headers into mapped sections',
  detect: detectPE,
  parse: parsePE,
  Lens,
  samples,
};
