import type { FormatPlugin } from '../../core/types';
import { detectSqlite, parseSqlite } from './parser';
import { SqliteLens } from './Lens';
import { sqliteSamples } from './sample';

export const format: FormatPlugin = {
  id: 'sqlite',
  name: 'SQLite3',
  extensions: ['sqlite', 'sqlite3', 'db'],
  tagline: 'B-tree page anatomy, cell pointers & freelist bloat X-ray',
  detect: detectSqlite,
  parse: parseSqlite,
  Lens: SqliteLens,
  samples: sqliteSamples,
};
