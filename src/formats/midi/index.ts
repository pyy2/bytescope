import type { FormatPlugin } from '../../core/types';
import { MidiLens } from './Lens';
import { detectMidi, parseMidi } from './parser';
import { midiSamples } from './sample';

export const format: FormatPlugin = {
  id: 'midi',
  name: 'MIDI Sequence',
  extensions: ['mid', 'midi'],
  tagline: 'MThd header, variable-length events & piano-roll X-ray',
  detect: detectMidi,
  parse: parseMidi,
  Lens: MidiLens,
  samples: midiSamples,
};
