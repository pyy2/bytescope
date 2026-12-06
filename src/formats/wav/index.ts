import type { FormatPlugin } from '../../core/types';
import { WavLens } from './Lens';
import { detectWav, parseWav } from './parser';
import { wavSamples } from './sample';

export const format: FormatPlugin = {
  id: 'wav',
  name: 'WAV Audio',
  extensions: ['wav'],
  tagline: 'RIFF chunk map, PCM decoder & byte-synced waveform',
  detect: detectWav,
  parse: parseWav,
  Lens: WavLens,
  samples: wavSamples,
};
