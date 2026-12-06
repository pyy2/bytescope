import type { FormatPlugin } from '../../core/types';
import { detectDex, parseDex } from './parser';
import { DexLens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'dex',
  name: 'Android DEX',
  extensions: ['dex'],
  tagline: 'Verify DEX integrity and trace member references through five ID pools',
  detect: detectDex,
  parse: parseDex,
  Lens: DexLens,
  samples,
};
