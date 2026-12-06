import type { FormatPlugin } from '../../core/types';
import { detectTar, parseTar } from './parser';
import { TarLens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'tar',
  name: 'TAR Archive',
  extensions: ['tar'],
  tagline: 'Inspect USTAR header fields, verify checksums, and trace 512-byte block alignment',
  detect: detectTar,
  parse: parseTar,
  Lens: TarLens,
  samples,
};
