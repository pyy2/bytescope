import { useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';

function lineage(regions: ByteRegion[], id: string | null): ByteRegion[] {
  for (const region of regions) {
    if (region.id === id) return [region];
    if (region.children?.length) {
      const path = lineage(region.children, id);
      if (path.length) return [region, ...path];
    }
  }
  return [];
}

export function BsonLens({ parsed, selection, onSelect }: LensProps) {
  const roots = parsed.regions;
  const path = useMemo(() => lineage(roots, selection.regionId), [roots, selection.regionId]);
  const selected = path.at(-1) ?? roots[0];
  if (!selected) return <p className="text-xs text-[var(--muted)]">No BSON document bytes.</p>;

  const container = selected.children ? selected : path.at(-2);
  const rows = container?.children ?? [];
  const containerPath = path.slice(0, container === selected ? path.length : -1);
  const fields = selected.fields ?? [];
  const issue = parsed.diagnostics.find(d => d.start !== undefined && d.start >= selected.start && d.start <= selected.end);
  const select = (r: ByteRegion, byte = r.start) => onSelect({ regionId: r.id, activeBytes: [byte] });

  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="BSON document explorer">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Document tree</h3>
        {roots.length > 1 && (
          <select
            className="rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1"
            aria-label="Choose BSON document"
            value={path[0]?.id ?? roots[0].id}
            onChange={e => {
              const root = roots.find(r => r.id === e.target.value);
              if (root) select(root);
            }}
          >
            {roots.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        )}
      </div>
      <nav aria-label="Document path" className="flex flex-wrap items-center gap-1 font-mono">
        {containerPath.map((r, i) => (
          <span key={r.id} className="flex items-center gap-1">
            {i > 0 && <span aria-hidden="true">›</span>}
            <button className="break-all underline" onClick={() => select(r)}>{r.name || '""'}</button>
          </span>
        ))}
      </nav>
      {container && (
        <div className="max-h-72 overflow-auto border-l-2 border-[var(--border)] pl-2">
          {rows.length === 0 && <p className="text-[var(--muted)]">No decoded elements</p>}
          {rows.map(r => {
            const color = regionColorVar(r.colorIndex);
            const size = r.end - r.start + 1;
            const percent = 100 * size / (container.end - container.start + 1);
            return (
              <button
                key={r.id}
                aria-pressed={r.id === selected.id}
                className="mb-1 grid w-full gap-1 rounded border p-2 text-left"
                style={{
                  borderColor: r.id === selected.id ? 'var(--accent)' : 'var(--border)',
                  background: `color-mix(in oklab, ${color} 10%, var(--surface))`,
                }}
                onClick={() => select(r)}
              >
                <span className="flex flex-wrap items-baseline gap-x-2">
                  <strong className="break-all font-mono">{r.name || '""'}</strong>
                  <span>{r.fields?.[0]?.value}</span>
                  <span className="ml-auto font-mono text-[var(--muted)]">{size} B {r.children && '›'}</span>
                </span>
                <span className="truncate text-[var(--muted)]">{r.summary}</span>
                <svg viewBox="0 0 100 3" preserveAspectRatio="none" className="h-1 w-full" aria-hidden="true">
                  <rect width="100" height="3" fill="var(--surface-2)" />
                  <rect x={100 * (r.start - container.start) / (container.end - container.start + 1)}
                    width={percent} height="3" fill={color} />
                </svg>
              </button>
            );
          })}
        </div>
      )}
      <div className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <div className="flex flex-wrap justify-between gap-2 font-mono">
          <strong className="break-all">{selected.name || '""'}</strong>
          <span>{hexOffset(selected.start)} – {hexOffset(selected.end)}</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {fields.map(f => {
            const offset = f.offset ?? selected.start;
            const active = selection.activeBytes.some(b => b >= offset && b < offset + (f.length ?? 1));
            return (
              <button
                key={f.key}
                onClick={() => select(selected, offset)}
                className="max-w-full break-all rounded border bg-[var(--surface)] px-2 py-1 text-left"
                style={{ borderColor: active ? 'var(--accent)' : 'var(--border)' }}
              >
                <span className="block text-[var(--muted)]">{f.key} · {f.length} B</span>
                <span className="font-mono">{f.value || '""'}</span>
              </button>
            );
          })}
        </div>
        {issue && <p>{issue.message} <span className="font-mono">@ {hexOffset(issue.start!)}</span></p>}
      </div>
    </section>
  );
}
