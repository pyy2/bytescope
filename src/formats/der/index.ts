import type { FormatPlugin } from '../../core/types';
import { DerLens } from './Lens';
import { detectDer, parseDer } from './parser';
import { derSamples } from './sample';

export const format: FormatPlugin = {
  id: 'der',
  name: 'ASN.1 DER / X.509',
  extensions: ['der', 'cer', 'crt'],
  tagline: 'Inspect ASN.1 tag, length and value encodings inside a certificate',
  detect: detectDer,
  parse: parseDer,
  Lens: DerLens,
  samples: derSamples,
};
