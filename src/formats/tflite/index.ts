import type { FormatPlugin } from '../../core/types';
import { TfliteLens } from './Lens';
import { detectTflite, parseTflite } from './parser';
import { tfliteSamples } from './sample';

export const format: FormatPlugin = {
  id: 'tflite',
  name: 'TensorFlow Lite Model',
  extensions: ['tflite'],
  tagline: 'FlatBuffer tables, tensor dataflow and runtime safety checks',
  detect: detectTflite,
  parse: parseTflite,
  Lens: TfliteLens,
  samples: tfliteSamples,
};
