import type { FormatPlugin } from '../../core/types';
import { Lz4Lens } from './Lens';
import { detectLz4, parseLz4 } from './parser';
import { lz4Samples } from './sample';

export const format: FormatPlugin = {
  id: 'lz4',
  name: 'LZ4 Frame',
  extensions: ['lz4'],
  tagline: 'Frame descriptor bits, block boundaries, and checksum verification',
  detect: detectLz4,
  parse: parseLz4,
  Lens: Lz4Lens,
  samples: lz4Samples,
};
