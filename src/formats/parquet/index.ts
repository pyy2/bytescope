import type { FormatPlugin } from '../../core/types';
import { ParquetLens } from './Lens';
import { detectParquet, parseParquet } from './parser';
import { parquetSamples } from './sample';

export const format: FormatPlugin = {
  id: 'parquet',
  name: 'Apache Parquet',
  extensions: ['parquet'],
  tagline: 'Row groups, column chunks and dictionary page storage',
  detect: detectParquet,
  parse: parseParquet,
  Lens: ParquetLens,
  samples: parquetSamples,
};
