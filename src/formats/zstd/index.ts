import type { FormatPlugin } from '../../core/types';
import { ZstdLens } from './Lens';
import { detectZstd, parseZstd } from './parser';
import { zstdSamples } from './sample';

export const format: FormatPlugin = {
  id: 'zstd',
  name: 'Zstandard Frame',
  extensions: ['zst', 'zstd'],
  tagline: 'Frame descriptors, block boundaries and content checksums',
  detect: detectZstd,
  parse: parseZstd,
  Lens: ZstdLens,
  samples: zstdSamples,
};
