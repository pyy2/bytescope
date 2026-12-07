import type { FormatPlugin } from '../../core/types';
import { PickleLens } from './Lens';
import { detectPickle, parsePickle } from './parser';
import { pickleSamples } from './sample';

export const format: FormatPlugin = {
  id: 'pickle',
  name: 'Python Pickle VM',
  extensions: ['pkl', 'pickle', 'joblib'],
  tagline: 'Step through pickle bytecode and inspect high-risk global references',
  detect: detectPickle,
  parse: parsePickle,
  Lens: PickleLens,
  samples: pickleSamples,
};
