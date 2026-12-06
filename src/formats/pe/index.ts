import type { FormatPlugin } from '../../core/types';
import { detectPE, parsePE } from './parser';
import { Lens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'pe',
  name: 'PE / Windows EXE',
  extensions: ['exe', 'dll'],
  tagline: 'Follow the DOS stub into PE headers and map section bytes to image addresses',
  detect: detectPE,
  parse: parsePE,
  Lens,
  samples,
};
