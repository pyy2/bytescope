import { useId } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { Hdf5Data } from './parser';

const rowHeight = 43;
const inset = 7;

export function Hdf5Lens({ bytes, parsed, selection, onSelect }: LensProps) {
  const arrow = useId();
  const data = parsed.data as Hdf5Data;
  const regions = parsed.regions;
  const signature = regions.find(r => r.id === 'signature');
  const superblock = regions.find(r => r.id === 'superblock');
  const regionAt = (offset: number) => regions.find(r => r.start <= offset && offset <= r.end);
  const selectedByte = selection.activeBytes[0] ?? selection.hoverByte;
  const selected = selectedByte != null
    ? regionAt(selectedByte)
    : regions.find(r => r.id === selection.regionId) ?? superblock ?? regions[0];
  const selectedCheck = data.checks.find(c => c.regionId === selected?.id);
  const pointers = data.pointers.filter(p => p.regionId === selected?.id);
  const regionIndex = new Map(regions.map((r, i) => [r.start, i]));
  const sourceIndex = new Map(regions.map((r, i) => [r.id, i]));
  const links = data.pointers.flatMap(pointer => {
    const from = sourceIndex.get(pointer.regionId);
    const to = pointer.target === null ? undefined : regionIndex.get(pointer.target);
    return from === undefined || to === undefined || from === to ? [] : [{ from, to, pointer }];
  });
  const height = regions.length * rowHeight + inset * 2;
  const select = (region: ByteRegion | undefined, start: number, length = 1) => {
    const activeBytes = Array.from({ length: Math.min(length, 32) }, (_, i) => start + i);
    onSelect({ regionId: region?.id ?? null, activeBytes });
  };

  if (!signature) {
    return <p className="text-sm text-[var(--muted)]">{parsed.diagnostics[0]?.message ?? parsed.summary}</p>;
  }
  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="HDF5 metadata explorer">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold text-sm">Metadata address map</h3>
        <div className="flex flex-wrap items-baseline gap-2 font-mono text-[var(--muted)]">
          {data.version !== undefined && <span>Superblock v{data.version}</span>}
          {superblock?.fields?.filter(f => f.key === 'Offset width' || f.key === 'Length width').map(field => (
            <button type="button" key={field.key} aria-label={`${field.key}, ${field.value} bytes`}
              onClick={() => select(superblock, field.offset!)}
              className="rounded border border-[var(--border)] px-1.5 hover:text-[var(--accent)]">
              {field.key === 'Offset width' ? 'Offsets' : 'Lengths'} {field.value} B
            </button>
          ))}
        </div>
      </header>

      <div className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-2">
        <div className="mb-2 flex justify-between text-[var(--muted)]">
          <span>File signature</span>
          <span className="font-mono">{hexOffset(signature.start)}</span>
        </div>
        <div className="grid grid-cols-8 gap-1">
          {['·', 'H', 'D', 'F', 'CR', 'LF', 'SUB', 'LF'].map((symbol, i) => {
            const offset = signature.start + i;
            const hot = selection.activeBytes.includes(offset);
            return (
              <button type="button" key={i} aria-label={`Signature byte ${i}, ${hex2(bytes[offset])}`}
                aria-pressed={hot} onClick={() => select(signature, offset)}
                className="rounded border py-1 text-center font-mono"
                style={{ borderColor: hot ? 'var(--accent)' : 'var(--border)',
                  background: hot ? 'color-mix(in oklab, var(--accent) 20%, var(--surface))' : 'var(--surface)' }}>
                <strong className="block">{hex2(bytes[offset])}</strong>
                <span className="text-[10px] text-[var(--muted)]">{symbol}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="max-h-96 overflow-auto rounded border border-[var(--border)] bg-[var(--surface)]">
        <svg viewBox={`0 0 500 ${height}`} className="block w-full" aria-label="Metadata blocks in physical file order">
          <defs>
            <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M 0 0 L 8 4 L 0 8 Z" fill="var(--muted)" />
            </marker>
          </defs>
          {links.map(({ from, to, pointer }) => {
            const y1 = inset + (from + 0.5) * rowHeight;
            const y2 = inset + (to + 0.5) * rowHeight;
            const lane = 429 + Math.min(58, Math.abs(to - from) * 11);
            const hot = pointer.regionId === selected?.id || regions[to].id === selected?.id;
            return (
              <path key={pointer.offset} d={`M 410 ${y1} C ${lane} ${y1}, ${lane} ${y2}, 411 ${y2}`}
                fill="none" stroke={hot ? 'var(--accent)' : 'var(--border)'} strokeWidth={hot ? 2.5 : 1.5}
                markerEnd={`url(#${arrow})`}>
                <title>{pointer.label} → {regions[to].name}</title>
              </path>
            );
          })}
          {regions.map((region, i) => {
            const hot = region === selected;
            const y = inset + i * rowHeight;
            const color = regionColorVar(region.colorIndex);
            const check = data.checks.find(item => item.regionId === region.id);
            const status = check ? (check.stored === check.computed ? '✓' : '×') : '';
            return (
              <g key={region.id} role="button" tabIndex={0} aria-label={`Select ${region.name}`} aria-pressed={hot}
                className="cursor-pointer" onClick={() => select(region, region.start)}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    select(region, region.start);
                  }
                }}>
                <title>{region.name} · {hexOffset(region.start)}–{hexOffset(region.end)}</title>
                <text x="12" y={y + 24} fill="var(--muted)" fontFamily="monospace" fontSize="12">
                  {hexOffset(region.start)}
                </text>
                <rect x="98" y={y + 2} width="312" height="36" rx="5"
                  fill={`color-mix(in oklab, ${color} ${hot ? 18 : 6}%, var(--surface))`}
                  stroke={hot ? 'var(--accent)' : 'var(--border)'} strokeWidth={hot ? 2 : 1} />
                <rect x="105" y={y + 10} width="3" height="20" rx="1.5" fill={color} />
                <text x="119" y={y + 25} fontSize="14" fontWeight="600" fill="var(--text)">
                  {region.name.length > 26 ? region.name.slice(0, 24) + '…' : region.name}
                </text>
                <text x="396" y={y + 25} textAnchor="end" fontFamily="monospace" fontSize="13" fill="var(--muted)">
                  {region.end - region.start + 1} B {status}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      {selected && (
        <div className="overflow-hidden rounded border border-[var(--border)]">
          <div className="bg-[var(--surface-2)] px-3 py-2">
            <div className="flex flex-wrap justify-between gap-1">
              <strong className="break-all">{selected.name}</strong>
              <span className="font-mono text-[var(--muted)]">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
            </div>
            <p className="mt-1 text-[var(--muted)]">{selected.summary}</p>
          </div>
          {pointers.map(pointer => {
            const target = pointer.target;
            const hot = selection.activeBytes.some(b => b >= pointer.offset && b < pointer.offset + pointer.width);
            return (
              <div key={pointer.offset} className="flex items-center gap-2 border-t border-[var(--border)] px-3 py-1.5">
                <button type="button" aria-pressed={hot}
                  onClick={() => select(selected, pointer.offset, pointer.width)}
                  className="grow rounded text-left hover:text-[var(--accent)]"
                  style={{ color: hot ? 'var(--accent)' : undefined }}>
                  <span className="block">{pointer.label}</span>
                  <span className="font-mono text-[var(--muted)]">{pointer.width} B @ {hexOffset(pointer.offset)}</span>
                </button>
                {target === null ? (
                  <span className="max-w-[45%] break-all text-right font-mono text-[var(--muted)]">
                    {pointer.value === 'Undefined' ? 'Undefined' : pointer.value + ' · out of range'}
                  </span>
                ) : (
                  <button type="button" onClick={() => select(regionAt(target), target)}
                    aria-label={`Follow ${pointer.label} to ${hexOffset(target)}`}
                    className="rounded border border-[var(--border)] px-2 py-1 font-mono text-[var(--accent)]">
                    → {hexOffset(target)}
                  </button>
                )}
              </div>
            );
          })}
          {selectedCheck && (
            <button type="button" onClick={() => select(selected, selectedCheck.offset, 4)}
              aria-pressed={selection.activeBytes.some(b => b >= selectedCheck.offset && b < selectedCheck.offset + 4)}
              className="w-full border-t border-[var(--border)] px-3 py-2 text-left hover:bg-[var(--surface-2)]">
              <strong>Lookup3 {selectedCheck.stored === selectedCheck.computed ? 'verified' : 'mismatch'}</strong>
              <span className="ml-2 font-mono">{hexOffset(selectedCheck.stored, 8)}</span>
              {selectedCheck.computed !== selectedCheck.stored && (
                <span className="block text-[var(--muted)]">Computed {hexOffset(selectedCheck.computed, 8)}</span>
              )}
            </button>
          )}
        </div>
      )}
      {!selected && selectedByte != null && (
        <p className="font-mono text-[var(--muted)]">{hexOffset(selectedByte)} · Outside decoded metadata</p>
      )}
    </section>
  );
}
