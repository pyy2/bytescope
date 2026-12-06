import { useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';

const pageSize = 12;
const control = 'rounded border border-[var(--border)] px-2 py-1 hover:border-[var(--accent)]';

export function ClassLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const index = useMemo(() => {
    const byId = new Map<string, ByteRegion>();
    const parents = new Map<string, ByteRegion>();
    function visit(region: ByteRegion, parent?: ByteRegion) {
      byId.set(region.id, region);
      if (parent) parents.set(region.id, parent);
      region.children?.forEach(child => visit(child, region));
    }
    parsed.regions.forEach(r => visit(r));
    return { byId, parents };
  }, [parsed]);

  const selected = index.byId.get(selection.regionId ?? '') ?? parsed.regions[0];
  if (!selected) return <p className="text-sm text-[var(--muted)]">No class header bytes available.</p>;
  const path = [selected];
  let parent = index.parents.get(selected.id);
  while (parent) {
    path.unshift(parent);
    parent = index.parents.get(parent.id);
  }
  const root = path[0];
  function select(r: ByteRegion) {
    onSelect({ regionId: r.id, activeBytes: [r.start] });
  }
  const buttonStyle = (r: ByteRegion, active: boolean) => ({
    borderColor: active ? regionColorVar(r.colorIndex) : 'var(--border)',
    background: active
      ? `color-mix(in oklab, ${regionColorVar(r.colorIndex)} 18%, var(--surface))`
      : 'var(--surface-2)',
  });
  const groups = path.filter(r => r.children?.length);
  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <strong className="text-base">{parsed.summary}</strong>
        <span className="font-mono text-[var(--muted)]">{formatByteSize(bytes.length)}</span>
      </header>
      <svg viewBox="0 0 600 20" preserveAspectRatio="none" className="block h-5 w-full rounded"
        aria-label="Proportional class file byte map">
        {parsed.regions.map(r => (
          <rect key={r.id} x={600 * r.start / bytes.length} y="0"
            width={600 * (r.end - r.start + 1) / bytes.length} height="20"
            fill={regionColorVar(r.colorIndex)} opacity={root === r ? 1 : 0.5}
            className="cursor-pointer" onClick={() => select(r)}>
            <title>{r.name} · {hexOffset(r.start)}–{hexOffset(r.end)}</title>
          </rect>
        ))}
        <rect x={600 * selected.start / bytes.length} y="15"
          width={Math.max(1, 600 * (selected.end - selected.start + 1) / bytes.length)}
          height="4" fill="var(--text)" pointerEvents="none" />
      </svg>
      <nav aria-label="Class file sections" className="flex flex-wrap gap-1">
        {parsed.regions.map(r => (
          <button type="button" key={r.id} className={control} style={buttonStyle(r, r === root)}
            aria-pressed={r === root} onClick={() => select(r)}>{r.name}</button>
        ))}
      </nav>
      {groups.map(group => {
        const rows = group.children!;
        const active = path[path.indexOf(group) + 1];
        const page = Math.floor(Math.max(0, rows.indexOf(active)) / pageSize) * pageSize;
        return (
          <section key={group.id} aria-label={group.name} className="space-y-1">
            <div className="flex items-center justify-between gap-2">
              <strong>{group.name}</strong>
              <span className="text-[var(--muted)]">
                {page + 1}–{Math.min(rows.length, page + pageSize)} of {rows.length}
              </span>
            </div>
            <div className="overflow-hidden rounded border border-[var(--border)]">
              {rows.slice(page, page + pageSize).map(r => (
                <button type="button" key={r.id} onClick={() => select(r)} aria-pressed={active === r}
                  style={buttonStyle(r, active === r)}
                  className="grid w-full grid-cols-[5ch_minmax(0,1fr)_minmax(0,1.5fr)] items-baseline gap-2 border-b px-2 py-1 text-left font-mono last:border-0">
                  <span className="text-[var(--muted)]">{r.start.toString(16).toUpperCase()}</span>
                  <span className="truncate">{r.name}</span>
                  <span className="truncate text-[var(--muted)]">{r.summary}</span>
                </button>
              ))}
            </div>
            {rows.length > pageSize && (
              <div className="flex gap-2">
                <button type="button" className={control} disabled={!page}
                  onClick={() => select(rows[page - pageSize])}>Previous</button>
                <button type="button" className={control} disabled={page + pageSize >= rows.length}
                  onClick={() => select(rows[page + pageSize])}>Next</button>
              </div>
            )}
          </section>
        );
      })}
      <div className="space-y-1 border-l-2 pl-2" style={{ borderColor: regionColorVar(selected.colorIndex) }}>
        <div className="flex flex-wrap justify-between gap-2">
          <strong className="break-all">{selected.name}</strong>
          <span className="font-mono text-[var(--muted)]">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
        </div>
        <p className="break-all">{selected.summary}</p>
        <div className="flex flex-wrap gap-1">
          {selected.fields?.slice(0, 16).map(f => {
            const ref = f.value.match(/^#(\d+)$/);
            const target = ref ? index.byId.get('cp-' + ref[1]) : undefined;
            const start = f.offset ?? selected.start;
            const length = f.length ?? 1;
            const active = selection.activeBytes.some(offset => offset >= start && offset < start + length);
            return (
              <button type="button" className={control} key={f.offset} style={buttonStyle(selected, active)}
                title={target ? 'Jump to constant pool entry' : 'Select field bytes'}
                onClick={() => target ? select(target) : onSelect({
                  regionId: selected.id,
                  activeBytes: Array.from({ length }, (_, i) => start + i),
                })}>
                {f.key} <span className="font-mono">{f.value}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
