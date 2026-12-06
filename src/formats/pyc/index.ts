import type { FormatPlugin } from '../../core/types';
import { PycLens } from './Lens';
import { detectPyc, parsePyc } from './parser';
import { pycSamples } from './sample';

export const format: FormatPlugin = {
  id: 'pyc',
  name: 'Python Bytecode',
  extensions: ['pyc'],
  tagline: 'Inspect cache validation fields and the serialized Python code object.',
  detect: detectPyc,
  parse: parsePyc,
  Lens: PycLens,
  samples: pycSamples,
};
