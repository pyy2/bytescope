import type { FormatPlugin } from '../../core/types';
import { ClassLens } from './Lens';
import { detectClass, parseClass } from './parser';
import { classSamples } from './sample';

export const format: FormatPlugin = {
  id: 'class',
  name: 'JVM Class File',
  extensions: ['class'],
  tagline: 'Explore the constant pool, class members, and their attributes',
  detect: detectClass,
  parse: parseClass,
  Lens: ClassLens,
  samples: classSamples,
};
