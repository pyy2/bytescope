import type { FormatPlugin } from '../../core/types';
import { WalLens } from './Lens';
import { detectWal, parseWal } from './parser';
import { walSamples } from './sample';

export const format: FormatPlugin = {
  id: 'sqlitewal',
  name: 'SQLite WAL Log',
  extensions: ['wal', 'sqlite-wal'],
  tagline: 'Page images, transaction commits, and rolling checksum verification',
  detect: detectWal,
  parse: parseWal,
  Lens: WalLens,
  samples: walSamples,
};
