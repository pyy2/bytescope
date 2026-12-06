import { useMemo, useState } from 'react';
import { findRegionAtOffset, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { LensProps } from '../../core/types';
import type { PdbAtom, PdbChain, PdbData, PdbResidue } from './parser';

const projections = ['Oblique', 'XY', 'XZ', 'YZ'] as const;
type Projection = typeof projections[number];
const pageSize = 12;
const plotSize = 480;
const width = 480;
const height = 220;

function project([x, y, z]: [number, number, number], plane: Projection) {
  switch (plane) {
    case 'XY': return [x, y];
    case 'XZ': return [x, z];
    case 'YZ': return [y, z];
    case 'Oblique': return [(x - z) / Math.SQRT2, (2 * y - x - z) / Math.sqrt(6)];
  }
}

function label(residue: PdbResidue) {
  return `${residue.name || '?'} ${residue.sequence ?? '?'}${residue.insertion}`;
}

function chainLabel(chain: PdbChain) {
  return `Chain ${chain.chainId || '(blank)'} · Model ${chain.model}`
    + (chain.segment > 1 ? ` · Segment ${chain.segment}` : '');
}

function layout(residues: PdbResidue[], plane: Projection) {
  const points = residues.map((residue, index) => {
    const atom = residue.alpha;
    if (!atom?.position) return null;
    const [x, y] = project(atom.position, plane);
    return { atom, residue, index, x, y, position: atom.position };
  });
  const positions = points.filter(point => point !== null);
  if (!positions.length) return null;
  const xs = positions.map(point => point.x);
  const ys = positions.map(point => point.y);
  const left = Math.min(...xs);
  const bottom = Math.min(...ys);
  const dx = Math.max(...xs) - left;
  const dy = Math.max(...ys) - bottom;
  const scale = Math.min((width - 60) / Math.max(1, dx), (height - 52) / Math.max(1, dy));
  const nodes = positions.map(point => ({
    ...point,
    x: width / 2 + (point.x - left - dx / 2) * scale,
    y: height / 2 - (point.y - bottom - dy / 2) * scale,
  }));
  const path = nodes.map((node, i) => {
    const prev = nodes[i - 1];
    // Break at a missing C-alpha or a spatial gap in the original 3D coordinates.
    const joined = prev && prev.index + 1 === node.index
      && Math.hypot(...node.position.map((value, axis) => value - prev.position[axis])) <= 4.5;
    return `${joined ? 'L' : 'M'} ${node.x} ${node.y}`;
  }).join(' ');
  return { nodes, path };
}

export function PdbLens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as PdbData;
  const [plane, setPlane] = useState<Projection>('Oblique');
  const byRecord = useMemo(() => {
    const locations = new Map<string, { chainIndex: number; residueIndex: number; atom: PdbAtom }>();
    data.chains.forEach((chain, chainIndex) => {
      chain.residues.forEach((residue, residueIndex) => {
        for (const atom of residue.atoms) {
          locations.set(atom.region.id, { chainIndex, residueIndex, atom });
        }
      });
    });
    return locations;
  }, [data]);
  const byte = selection.activeBytes[0];
  const byteRegion = byte === undefined ? null : findRegionAtOffset(parsed.regions, byte);
  const active = byRecord.get(selection.regionId ?? byteRegion?.id ?? '');
  const chainIndex = active?.chainIndex ?? 0;
  const chain = data.chains[chainIndex];
  const residueIndex = active?.residueIndex ?? 0;
  const pageStart = Math.floor(residueIndex / pageSize) * pageSize;
  const plotStart = Math.floor(residueIndex / plotSize) * plotSize;
  const plot = useMemo(() => layout(chain?.residues.slice(plotStart, plotStart + plotSize) ?? [], plane),
    [chain, plotStart, plane]);
  const color = regionColorVar(chainIndex + 3);

  function selectAtom(atom: PdbAtom) {
    const { id, start, end } = atom.region;
    // Select a full record with its terminator, bounding allocation on overlong lines.
    const length = Math.min(end - start + 1, 82);
    onSelect({ regionId: id, activeBytes: Array.from({ length }, (_, i) => start + i) });
  }

  function selectResidue(residue: PdbResidue) {
    selectAtom(residue.alpha ?? residue.atoms[0]);
  }

  if (!chain) {
    return <p className="text-xs text-[var(--muted)]">No atom records in this entry.</p>;
  }

  const picked = active ? chain.residues[residueIndex] : null;
  const control = 'rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1';
  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="PDB structure">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">C-alpha backbone</h3>
        <select
          className={control}
          aria-label="Chain and model"
          value={chainIndex}
          onChange={event => selectResidue(data.chains[Number(event.target.value)].residues[0])}
        >
          {data.chains.map((item, i) => <option key={i} value={i}>{chainLabel(item)}</option>)}
        </select>
      </header>

      <div className="overflow-hidden rounded border border-[var(--border)] bg-[var(--surface-2)]">
        <div className="flex items-center justify-between gap-2 px-3 pt-2">
          <span className="font-mono text-[var(--muted)]">{data.entryId || 'Projection'}</span>
          <div role="group" aria-label="Projection" className="flex gap-1">
            {projections.map(value => (
              <button
                key={value} type="button" aria-pressed={plane === value}
                className={control}
                style={plane === value ? { color: 'var(--accent)', borderColor: 'var(--accent)' } : {}}
                onClick={() => setPlane(value)}
              >
                {value}
              </button>
            ))}
          </div>
        </div>
        {plot ? (
          <svg viewBox={`0 0 ${width} ${height}`} className="block w-full" aria-label={`${plane} C-alpha projection`}>
            <path d={plot.path} stroke={color} strokeWidth="2" fill="none" strokeLinejoin="round" />
            {plot.nodes.map(node => {
              const selected = Boolean(active && node.index + plotStart === residueIndex);
              const title = `${label(node.residue)} · C-alpha #${node.atom.serial ?? '?'}`;
              return (
                <g
                  key={node.atom.region.id} role="button" tabIndex={0} aria-label={title}
                  aria-pressed={selected} className="cursor-pointer"
                  transform={`translate(${node.x} ${node.y})`}
                  onClick={() => selectAtom(node.atom)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      selectAtom(node.atom);
                    }
                  }}
                >
                  <title>{title}</title>
                  <circle r="9" fill={selected ? 'var(--accent)' : 'transparent'} />
                  <circle
                    r="4.5" fill={selected ? 'var(--surface)' : color}
                    stroke="var(--surface-2)" strokeWidth="1.5"
                  />
                </g>
              );
            })}
          </svg>
        ) : (
          <p className="p-6 text-center text-[var(--muted)]">No plottable C-alpha positions in this chain segment.</p>
        )}
        {chain.residues.length > plotSize && (
          <p className="px-3 pb-2 text-[var(--muted)]">
            Projection covers rows {plotStart + 1}–{Math.min(chain.residues.length, plotStart + plotSize)}.
          </p>
        )}
        {active && picked && (
          <div className="border-t border-[var(--border)] px-3 py-2 font-mono" aria-live="polite">
            {label(picked)} · {active.atom.name} #{active.atom.serial ?? '?'} · {hexOffset(active.atom.region.start)}
            {active.atom.position && <span> · ({active.atom.position.join(', ')}) Å</span>}
          </div>
        )}
      </div>

      <table className="w-full border-collapse text-left">
        <caption className="pb-1 text-left font-semibold">Residues · {chainLabel(chain)}</caption>
        <thead className="text-[var(--muted)]">
          <tr><th>Residue</th><th>Atoms</th><th>C-alpha serial</th></tr>
        </thead>
        <tbody>
          {chain.residues.slice(pageStart, pageStart + pageSize).map((residue, i) => {
            const selected = Boolean(active && pageStart + i === residueIndex);
            return (
              <tr
                key={pageStart + i} className="border-t border-[var(--border)] font-mono"
                style={{ background: selected ? `color-mix(in oklab, ${color} 18%, var(--surface))` : undefined }}
              >
                <td>
                  <button type="button" className="py-1 pr-3 hover:underline" aria-pressed={selected}
                    onClick={() => selectResidue(residue)}>
                    {label(residue)}
                  </button>
                </td>
                <td>{residue.atoms.length}</td>
                <td>{residue.alpha?.serial ?? '—'}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {chain.residues.length > pageSize && (
        <nav className="flex items-center justify-between" aria-label="Residue pages">
          <button type="button" className={control} disabled={!pageStart}
            onClick={() => selectResidue(chain.residues[pageStart - pageSize])}>Previous</button>
          <span>{pageStart + 1}–{Math.min(chain.residues.length, pageStart + pageSize)} of {chain.residues.length}</span>
          <button type="button" className={control} disabled={pageStart + pageSize >= chain.residues.length}
            onClick={() => selectResidue(chain.residues[pageStart + pageSize])}>Next</button>
        </nav>
      )}
    </section>
  );
}
