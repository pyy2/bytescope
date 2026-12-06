import type { FormatPlugin } from '../../core/types';
import { PdbLens } from './Lens';
import { detectPdb, parsePdb } from './parser';
import { pdbSamples } from './sample';

export const format: FormatPlugin = {
  id: 'pdb',
  name: 'PDB Protein Structure',
  extensions: ['pdb', 'ent'],
  tagline: 'Explore C-alpha backbones and trace residues to their coordinate records',
  detect: detectPdb,
  parse: parsePdb,
  Lens: PdbLens,
  samples: pdbSamples,
};
