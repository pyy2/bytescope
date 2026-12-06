import type { FormatPlugin } from '../../core/types';
import { IcoLens } from './Lens';
import { detectIco, parseIco } from './parser';
import { icoSamples } from './sample';

export const format: FormatPlugin = {
  id: 'ico',
  name: 'Windows ICO',
  extensions: ['ico', 'cur'],
  tagline: 'Icon directories, cursor hotspots and embedded bitmap or PNG images',
  detect: detectIco,
  parse: parseIco,
  Lens: IcoLens,
  samples: icoSamples,
};
