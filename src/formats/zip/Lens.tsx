import type { LensProps } from '../../core/types';

export function ZipLens({ bytes, parsed, selection, onSelect }: LensProps) {
  return (
    <section className="space-y-2 text-xs" aria-label="ZIP archive layout">
      <header className="flex justify-between">
        <strong>Archive byte map</strong>
        <span style={{ color: 'var(--muted)' }}>{parsed.summary}</span>
      </header>
      {parsed.regions.map(region => {
        const color = `var(--c${region.colorIndex})`;
        const selected = region.id === selection.regionId ||
          selection.activeBytes.some(at => at >= region.start && at <= region.end);
        return (
          <button type="button" key={region.id} aria-pressed={selected}
            className="block w-full rounded border p-2 text-left"
            style={{ borderColor: selected ? 'var(--accent)' : 'var(--border)',
              color: 'var(--text)', background: `color-mix(in oklab, ${color} ${selected ? 24 : 8}%, var(--surface))` }}
            onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}>
            <span className="flex justify-between gap-2">
              <strong className="truncate">{region.name}</strong>
              <code>{region.start}–{region.end}</code>
            </span>
            <svg viewBox="0 0 1000 6" preserveAspectRatio="none" width="100%" height="6" aria-hidden="true">
              <rect width="1000" height="6" fill="var(--surface-2)" />
              <rect x={1000 * region.start / bytes.length} height="6" fill={color}
                width={Math.max(2, 1000 * (region.end - region.start + 1) / bytes.length)} />
            </svg>
            {selected && <span>{region.summary}</span>}
          </button>
        );
      })}
    </section>
  );
}
