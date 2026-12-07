import type { FormatPlugin } from '../../core/types';
import { KerasLens } from './Lens';
import { detectKeras, parseKeras } from './parser';
import { kerasSamples } from './sample';

export const format: FormatPlugin = {
  id: 'keras',
  name: 'Keras Model Archive',
  extensions: ['keras'],
  tagline: 'Layer architecture, archive members and deserialization risks',
  detect: detectKeras,
  parse: parseKeras,
  Lens: KerasLens,
  samples: kerasSamples,
};
