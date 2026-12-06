import type { SampleFixture } from '../../core/types';

function atom(
  tag: 'ATOM' | 'HETATM', serial: number, name: string, residue: string,
  chain: string, sequence: number, x: number, y: number, z: number, element: string,
) {
  const xyz = [x, y, z].map(value => value.toFixed(3).padStart(8)).join('');
  return tag.padEnd(6) + String(serial).padStart(5) + '  ' + name.padEnd(3)
    + ' ' + residue.padStart(3) + ' ' + chain + String(sequence).padStart(4)
    + '    ' + xyz + '  1.00 12.00          ' + element.padStart(2);
}

function header(classification: string, id: string) {
  return 'HEADER    ' + classification.padEnd(40) + '03-MAR-24   ' + id;
}

function encode(lines: string[]) {
  return new TextEncoder().encode(lines.map(line => line.padEnd(80)).join('\n') + '\n');
}

function buildHelix() {
  const lines = [
    header('MODEL PEPTIDE', '0HEL'),
    'TITLE     IDEALIZED HELICAL PEPTIDE WITH ETHYLENE GLYCOL',
  ];
  const residues = ['ALA', 'GLU', 'LEU', 'LYS', 'ALA', 'GLN', 'LEU', 'SER', 'ALA', 'GLU', 'LEU', 'LYS'];
  // An idealized C-alpha trace: 3.6 residues per turn and 1.5 Å rise per residue.
  for (const [i, residue] of residues.entries()) {
    const theta = i * Math.PI * 5 / 9;
    lines.push(atom('ATOM', i + 1, 'CA', residue, 'A', i + 1,
      i * 1.5, 2.3 * Math.cos(theta), 2.3 * Math.sin(theta), 'C'));
  }
  lines.push(
    'TER      13      LYS A  12',
    atom('HETATM', 14, 'O1', 'EDO', 'B', 101, 7.4, 4.2, 1.1, 'O'),
    atom('HETATM', 15, 'C1', 'EDO', 'B', 101, 8.7, 4.6, 1.5, 'C'),
    atom('HETATM', 16, 'C2', 'EDO', 'B', 101, 9.1, 5.9, 0.8, 'C'),
    atom('HETATM', 17, 'O2', 'EDO', 'B', 101, 10.4, 6.2, 1.3, 'O'),
    'CONECT   14   15', 'CONECT   15   14   16',
    'CONECT   16   15   17', 'CONECT   17   16',
    'END',
  );
  return encode(lines);
}

function buildDamaged() {
  const damaged = atom('ATOM', 2, 'CA', 'SER', 'A', 2, 3.8, 0, 0, 'C');
  return encode([
    header('DAMAGED COORDINATE EXPORT', '0ERR'),
    'TITLE     PARTIALLY OVERWRITTEN COORDINATE AND STALE CONNECTIVITY',
    atom('ATOM', 1, 'CA', 'GLY', 'A', 1, 0, 0, 0, 'C'),
    damaged.slice(0, 38) + '   *****' + damaged.slice(46),
    'CONECT    1  900',
    'END',
  ]);
}

export const pdbSamples: SampleFixture[] = [
  {
    id: 'peptide-helix', name: 'Helical peptide', fileName: 'helix.pdb',
    description: 'Twelve C-alpha positions along a synthetic helix, with a bound ethylene glycol molecule.',
    build: buildHelix,
  },
  {
    id: 'damaged-export', name: 'Damaged coordinate export', fileName: 'damaged.ent',
    description: 'An overwritten Y coordinate and a bond to an absent atom in a two-residue fragment.',
    build: buildDamaged,
  },
];
