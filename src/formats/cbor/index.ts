import type { FormatPlugin } from '../../core/types';
import { CborLens } from './Lens';
import { detectCbor, parseCbor } from './parser';
import { cborSamples } from './sample';

export const format: FormatPlugin = {
  id: 'cbor',
  name: 'CBOR (RFC 8949)',
  extensions: ['cbor'],
  tagline: 'Inspect initial-byte bit fields, tagged values, and nested items',
  detect: detectCbor,
  parse: parseCbor,
  Lens: CborLens,
  samples: cborSamples,
};
