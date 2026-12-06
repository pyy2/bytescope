import type { FormatPlugin } from '../../core/types';
import { Mp3Lens } from './Lens';
import { parseMp3, detectMp3 } from './parser';
import { mp3Samples } from './sample';

export const format: FormatPlugin = {
  id: 'mp3',
  name: 'MP3 Audio',
  extensions: ['mp3'],
  tagline: 'ID3 metadata, artwork bloat & MPEG frame timeline',
  detect: detectMp3,
  parse: parseMp3,
  Lens: Mp3Lens,
  samples: mp3Samples,
};
