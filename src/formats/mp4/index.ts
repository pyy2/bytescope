import type { FormatPlugin } from '../../core/types';
import { detectMp4, parseMp4 } from './parser';
import { Mp4Lens } from './Lens';
import { mp4Samples } from './sample';

export const format: FormatPlugin = {
  id: 'mp4',
  name: 'MP4 / ISO BMFF',
  extensions: ['mp4', 'm4a', 'mov'],
  tagline: 'ISO BMFF atom tree & streaming fast-start timeline',
  detect: detectMp4,
  parse: parseMp4,
  Lens: Mp4Lens,
  samples: mp4Samples,
};
