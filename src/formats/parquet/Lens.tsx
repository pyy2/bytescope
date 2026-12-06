import { useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, flattenRegions, formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { GroupLayout } from './parser';

export function ParquetLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const { groups } = parsed.data as { groups: GroupLayout[] };
  const regions = useMemo(() => flattenRegions(parsed.regions), [parsed.regions]);
  const byId = useMemo(() => new Map(regions.map(r => [r.id, r])), [regions]);
  const selected = byId.get(selection.regionId ?? '') ??
    findRegionAtOffset(regions, selection.activeBytes[0] ?? -1);
  const group = groups.find(g => g.record.id === selected?.id || g.chunks.some(c =>
    selected && selected.start >= c.start && selected.end <= c.end)) ?? groups[0];
  const framing = parsed.regions.filter(r => ['header', 'metadata', 'trailer'].includes(r.category));
  function select(r: ByteRegion) {
    onSelect({ regionId: r.id, activeBytes: [r.start] });
  }
  function tile(r: ByteRegion, detail: string) {
    const color = regionColorVar(r.colorIndex);
    const active = selected?.id === r.id;
    return (
      <button key={r.id} type="button" aria-pressed={active} onClick={() => select(r)}
        className="rounded border px-2 py-1 text-left"
        style={{
          borderColor: active ? 'var(--accent)' : 'var(--border)',
          background: `color-mix(in oklab, ${color} ${active ? 30 : 9}%, var(--surface))`,
        }}>
        <span className="block font-semibold">{r.name}</span>
        <span className="font-mono text-[var(--muted)]">{detail}</span>
      </button>
    );
  }

  // Plot physical offsets independently of row-group order in the footer.
  const spans = parsed.regions.flatMap(r => r.category === 'payload' && r.children ? r.children : [r]);
  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="Parquet layout">
      <div className="flex justify-between">
        <strong>Physical file layout</strong>
        <span className="font-mono">{formatByteSize(bytes.length)}</span>
      </div>
      {bytes.length > 0 && (
        <svg viewBox={`0 0 ${bytes.length} 32`} preserveAspectRatio="none"
          className="h-8 w-full rounded bg-[var(--surface-2)]" aria-label="Byte-proportional file map">
          {spans.map(r => (
            <rect key={r.id} x={r.start} y={2} height={28} width={r.end - r.start + 1}
              fill={regionColorVar(r.colorIndex)} className="cursor-pointer"
              onClick={() => select(r)}>
              <title>{r.name} · {hexOffset(r.start)}–{hexOffset(r.end)}</title>
            </rect>
          ))}
          {selected && (
            <rect x={selected.start} width={selected.end - selected.start + 1} y={1} height={30}
              fill="none" stroke="var(--text)" strokeWidth="2" vectorEffect="non-scaling-stroke"
              pointerEvents="none" />
          )}
        </svg>
      )}
      <div className="flex flex-wrap gap-x-3 gap-y-1">
        {parsed.bloat.map(s => (
          <button type="button" key={s.label} onClick={() => {
            const r = byId.get(s.regionId ?? '');
            if (r) select(r);
          }}>
            <span style={{ color: regionColorVar(s.colorIndex) }}>■ </span>
            {s.label} · {formatByteSize(s.bytes)}
          </button>
        ))}
      </div>
      <div className="flex flex-wrap gap-1">
        {framing.map(r => tile(r, r.id === 'length' ? r.summary : hexOffset(r.start)))}
      </div>
      {group && (
        <div className="space-y-2 rounded border border-[var(--border)] p-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label>
              <select aria-label="Row group" value={group.record.id} className="bg-[var(--surface-2)] p-1"
                onChange={event => select(byId.get(event.target.value)!)}>
                {groups.map(g => <option key={g.record.id} value={g.record.id}>{g.record.name}</option>)}
              </select>
            </label>
            {tile(group.record, group.record.summary)}
          </div>
          {group.chunks.map(c => (
            <div key={c.id} className="grid gap-2 border-t border-[var(--border)] pt-2 sm:grid-cols-[1fr_2fr]">
              {tile(c, c.summary)}
              <div className="flex flex-wrap items-center gap-1">
                {c.children?.map(p => tile(p, formatByteSize(p.end - p.start + 1)))}
              </div>
            </div>
          ))}
        </div>
      )}
      {selected && (
        <div aria-live="polite" className="rounded bg-[var(--surface-2)] p-2">
          <strong>{selected.name}</strong> · {hexOffset(selected.start)}–{hexOffset(selected.end)}
          <div className="text-[var(--muted)]">{selected.summary}</div>
        </div>
      )}
    </section>
  );
}
