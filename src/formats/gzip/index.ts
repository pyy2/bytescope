import type { FormatPlugin } from '../../core/types';
import { detect, parse } from './parser';
import { Lens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'gzip',
  name: 'GZIP Stream',
  extensions: ['gz', 'tgz'],
  tagline: 'Inspect member headers, compressed data and integrity fields',
  detect,
  parse,
  Lens,
  samples,
};
