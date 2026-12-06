import type { FormatPlugin } from '../../core/types';
import { BsonLens } from './Lens';
import { detectBson, parseBson } from './parser';
import { bsonSamples } from './sample';

export const format: FormatPlugin = {
  id: 'bson',
  name: 'MongoDB BSON',
  extensions: ['bson'],
  tagline: 'Nested documents, element tags and byte boundaries',
  detect: detectBson,
  parse: parseBson,
  Lens: BsonLens,
  samples: bsonSamples,
};
