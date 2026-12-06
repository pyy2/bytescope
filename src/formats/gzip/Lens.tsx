import type { LensProps } from '../../core/types';

export function Lens({ parsed, selection, onSelect, bytes }: LensProps) {
  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <h3 className="font-semibold">Member byte map</h3>
      <svg viewBox="0 0 600 26" width="100%" aria-label="Byte distribution">
        {parsed.regions.map(region => (
          <rect key={region.id}
            x={600 * region.start / bytes.length}
            width={600 * (region.end - region.start + 1) / bytes.length}
            height="26" fill={`var(--c${region.colorIndex})`}
            stroke="var(--surface)"
            onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}>
            <title>{region.name} · {region.summary}</title>
          </rect>
        ))}
      </svg>
      <div className="grid grid-cols-2 gap-2">
        {parsed.regions.map(region => {
          const active = selection.regionId === region.id ||
            selection.activeBytes.some(byte => byte >= region.start && byte <= region.end);
          const color = `var(--c${region.colorIndex})`;
          return (
            <button type="button" key={region.id} aria-pressed={active}
              className="rounded border p-2 text-left break-all"
              style={{
                borderColor: active ? 'var(--accent)' : 'var(--border)',
                background: `color-mix(in oklab, ${color} ${active ? 30 : 9}%, var(--surface))`,
              }}
              onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}>
              <span className="block font-mono text-[var(--muted)]">{region.start}–{region.end}</span>
              <strong>{region.name}</strong>
              <span className="block">{region.summary}</span>
            </button>
          );
        })}
      </div>
    </section>
  );
}
