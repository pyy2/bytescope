import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SelectionState } from '../../../core/types';
import { format } from '../index';
import { detectPdb, parsePdb, type PdbData } from '../parser';
import { pdbSamples } from '../sample';

const encode = (text: string) => new TextEncoder().encode(text);
const clean = pdbSamples[0].build();
const lines = new TextDecoder().decode(clean).trimEnd().split('\n');
const firstAtom = lines[2];

describe('PDB detection', () => {
  it('recognizes HEADER, ATOM and HETATM records regardless of suffix', () => {
    for (const line of [lines[0], firstAtom, lines[15]]) {
      expect(detectPdb(encode(line), 'download')).toBe(true);
    }
    expect(detectPdb(encode('REMARK   1 GENERATED MODEL\r\n' + firstAtom), 'protein.ENT')).toBe(true);
    expect(format.extensions).toEqual(['pdb', 'ent']);
  });

  it('rejects other binary formats, ambiguous text and misleading extensions', () => {
    for (const prefix of ['\x89PNG', 'SQLite format 3\0', '\0asm', '%PDF-', 'PK\x03\x04', '\x7fELF']) {
      const bytes = Uint8Array.from(prefix + '\n' + firstAtom, char => char.charCodeAt(0));
      expect(detectPdb(bytes, 'other.bin')).toBe(false);
      expect(detectPdb(bytes, 'other.pdb')).toBe(false);
    }
    for (const prefix of ['', 'HEADER section', 'ATOM    17 test', 'ATOMIX', 'HETATM', 'END']) {
      expect(detectPdb(encode(prefix), 'misleading.pdb')).toBe(false);
    }
    expect(detectPdb(encode(firstAtom.slice(0, 30) + '     3xx' + firstAtom.slice(38)))).toBe(false);
  });
});

describe('PDB fixed columns', () => {
  it('decodes the clean trace, ligand, connectivity and inclusive record bounds', () => {
    const parsed = parsePdb(clean);
    const data = parsed.data as PdbData;
    expect(parsed.diagnostics).toEqual([]);
    expect(data.entryId).toBe('0HEL');
    expect(data.title).toBe('IDEALIZED HELICAL PEPTIDE WITH ETHYLENE GLYCOL');
    expect(data.atomCount).toBe(16);
    expect(data.chains.map(c => [c.chainId, c.residues.length])).toEqual([['A', 12], ['B', 1]]);
    expect(data.chains[0].residues[0]).toMatchObject({
      sequence: 1, name: 'ALA', insertion: '',
      alpha: { serial: 1, name: 'CA', element: 'C', position: [0, 2.3, 0] },
    });
    expect(data.chains[1].residues[0].alpha).toBeNull();
    expect(data.chains[1].residues[0].atoms).toHaveLength(4);
    expect(parsed.regions[0]).toMatchObject({ start: 0, end: 80 });
    expect(parsed.regions[0].fields).toContainEqual({
      key: 'Deposition date', value: '03-MAR-24', offset: 50, length: 9,
    });
    expect(parsed.regions[2]).toMatchObject({ start: 162, end: 242 });
    expect(parsed.regions[2].fields).toContainEqual({ key: 'Y', value: '2.300', offset: 200, length: 8 });
    expect(parsed.regions[15].fields).toContainEqual({ key: 'Element', value: 'O', offset: 1291, length: 2 });
    expect(parsed.regions[20].fields?.slice(1)).toEqual([
      { key: 'Source serial', value: '15', offset: 1626, length: 5 },
      { key: 'Bonded serial', value: '14', offset: 1631, length: 5 },
      { key: 'Bonded serial', value: '16', offset: 1636, length: 5 },
    ]);
    expect(parsed.regions.at(-1)).toMatchObject({ name: 'END', start: 1863, end: 1943 });
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(clean.length);
  });

  it('locates overwritten coordinates and missing CONECT serials', () => {
    const parsed = parsePdb(pdbSamples[1].build());
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({ code: 'INVALID_NUMBER', start: 281, end: 288 }),
      expect.objectContaining({ code: 'UNKNOWN_SERIAL', start: 335, end: 339 }),
    ]);
    const damaged = (parsed.data as PdbData).chains[0].residues[1];
    expect(damaged.alpha).toBeNull();
    expect(damaged.atoms[0].position).toBeNull();
  });

  it('preserves column offsets in subarrays with CRLF, CR and unterminated records', () => {
    const storage = encode('skipTITLE     FIRST\r\nTITLE    2SECOND\r' + firstAtom + '\nEND\nextra');
    const parsed = parsePdb(storage.subarray(4));
    expect((parsed.data as PdbData).title).toBe('FIRST SECOND');
    expect(parsed.regions.map(r => [r.start, r.end])).toEqual([
      [0, 16], [17, 33], [34, 114], [115, 118], [119, 123],
    ]);
    expect(parsed.diagnostics).toMatchObject([{ code: 'DATA_AFTER_END', start: 119, end: 123 }]);
    expect(parsePdb(encode('END')).regions[0]).toMatchObject({ start: 0, end: 2 });
  });

  it('separates models, TER segments and insertions and picks a primary conformer', () => {
    const altB = firstAtom.slice(0, 16) + 'B' + firstAtom.slice(17);
    const insertion = firstAtom.slice(0, 26) + 'A' + firstAtom.slice(27);
    const parsed = parsePdb(encode([
      'MODEL        1', altB, firstAtom, insertion, 'TER', firstAtom, 'ENDMDL',
      'MODEL        2', firstAtom, 'ENDMDL', 'END',
    ].join('\n')));
    const { chains } = parsed.data as PdbData;
    expect(chains.map(c => [c.model, c.segment])).toEqual([['1', 1], ['1', 2], ['2', 1]]);
    expect(chains[0].residues.map(r => r.insertion)).toEqual(['', 'A']);
    expect(chains[0].residues[0].alpha?.altLoc).toBe('');
    expect(chains[0].residues[0].atoms).toHaveLength(2);
  });

  it('returns bounded regions, fields and diagnostics for every prefix of both samples', () => {
    for (const sample of pdbSamples) {
      const bytes = sample.build();
      for (let n = 0; n <= bytes.length; n++) {
        const parsed = parsePdb(bytes.subarray(0, n));
        for (const r of parsed.regions) {
          if (r.start < 0 || r.start > r.end || r.end >= n) throw new Error(`Region outside prefix ${n}`);
          for (const f of r.fields ?? []) {
            if (f.offset! < r.start || f.length! < 1 || f.offset! + f.length! - 1 > r.end) {
              throw new Error(`Invalid ${f.key} range for prefix ${n}`);
            }
          }
        }
        for (const d of parsed.diagnostics) {
          if (d.start !== undefined && (d.start < 0 || d.end! < d.start || d.end! >= n)) {
            throw new Error(`Invalid ${d.code} range for prefix ${n}`);
          }
        }
      }
    }
    expect(parsePdb(new Uint8Array()).diagnostics[0].code).toBe('EMPTY_PDB');
    expect(parsePdb(encode('ATOM    ')).diagnostics.map(d => d.code)).toContain('SHORT_ATOM');
    const partial = parsePdb(encode(firstAtom.slice(0, 52))).data as PdbData;
    expect(partial.chains[0].residues[0].alpha).toBeNull();
  });
});

describe('PDB backbone lens', () => {
  afterEach(cleanup);

  it('selects ATOM bytes from the SVG and tracks external residue and chain selections', () => {
    const parsed = parsePdb(clean);
    const onSelect = vi.fn();
    const show = (regionId: string | null, activeBytes: number[]) => {
      const selection: SelectionState = { regionId, activeBytes, hoverByte: null };
      return createElement(format.Lens, { bytes: clean, parsed, selection, onSelect });
    };
    const view = render(show(null, []));
    const point = view.getByRole('button', { name: 'ALA 1 · C-alpha #1' });
    fireEvent.click(point);
    expect(onSelect).toHaveBeenCalledWith({
      regionId: parsed.regions[2].id, activeBytes: Array.from({ length: 81 }, (_, i) => 162 + i),
    });
    view.rerender(show(null, [200]));
    expect(point.getAttribute('aria-pressed')).toBe('true');
    const transform = point.getAttribute('transform');
    fireEvent.click(view.getByRole('button', { name: 'YZ' }));
    expect(point.getAttribute('transform')).not.toBe(transform);
    view.rerender(show(parsed.regions[16].id, []));
    expect(view.getByRole('button', { name: 'EDO 101' }).getAttribute('aria-pressed')).toBe('true');
    expect(view.getByText(/No plottable C-alpha/)).toBeTruthy();
    fireEvent.change(view.getByRole('combobox'), { target: { value: '0' } });
    expect(onSelect.mock.lastCall?.[0].regionId).toBe(parsed.regions[2].id);
  });
});
