import type { FormatPlugin } from '../../core/types';
import { FlacLens } from './Lens';
import { detectFlac, parseFlac } from './parser';
import { flacSamples } from './sample';

export const format: FormatPlugin = {
  id: 'flac',
  name: 'FLAC Audio',
  extensions: ['flac'],
  tagline: 'Stream metadata, seek points and frame header checksums',
  detect: detectFlac,
  parse: parseFlac,
  Lens: FlacLens,
  samples: flacSamples,
};
