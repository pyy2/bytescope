import type { FormatPlugin } from '../../core/types';
import { OggLens } from './Lens';
import { detectOgg, parseOgg } from './parser';
import { oggSamples } from './sample';

export const format: FormatPlugin = {
  id: 'ogg',
  name: 'Ogg Container',
  extensions: ['ogg', 'oga', 'ogv'],
  tagline: 'Logical stream multiplexing, page headers and packet lacing',
  detect: detectOgg,
  parse: parseOgg,
  Lens: OggLens,
  samples: oggSamples,
};
