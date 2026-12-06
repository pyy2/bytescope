import type { FormatPlugin } from '../../core/types';
import { GitPackLens } from './Lens';
import { detect, parse } from './parser';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'gitpack',
  name: 'Git Packfile',
  extensions: ['pack'],
  tagline: 'Packed object streams, delta ancestry and SHA-1 integrity',
  detect,
  parse,
  Lens: GitPackLens,
  samples,
};
