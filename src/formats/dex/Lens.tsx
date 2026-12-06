import type { LensProps } from '../../core/types';

export function DexLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const header = parsed.regions.find(r => r.id === 'header');
  if (!header) return <p>{parsed.diagnostics[0]?.message}</p>;
  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <h3 className="font-semibold">DEX file layout</h3>
      {parsed.regions.map(region => {
        const color = 'var(--c' + region.colorIndex + ')';
        const active = selection.regionId === region.id ||
          selection.activeBytes.some(b => b >= region.start && b <= region.end);
        return (
          <button key={region.id} type="button" aria-pressed={active}
            className="block w-full rounded border p-2 text-left"
            style={{ borderColor: active ? 'var(--accent)' : 'var(--border)',
              background: active ? 'color-mix(in oklab, ' + color + ' 18%, var(--surface))' : 'var(--surface)' }}
            onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}>
            <strong>{region.name}</strong> · {region.summary}
            <svg viewBox="0 0 1000 6" preserveAspectRatio="none" className="my-1 h-2 w-full" aria-hidden="true">
              <rect width="1000" height="6" fill="var(--surface-2)" />
              <rect x={1000 * region.start / bytes.length} height="6"
                width={Math.max(1, 1000 * (region.end - region.start + 1) / bytes.length)} fill={color} />
            </svg>
            <span className="font-mono text-[var(--muted)]">
              0x{region.start.toString(16)} – 0x{region.end.toString(16)}
            </span>
          </button>
        );
      })}
      <div className="grid gap-1 sm:grid-cols-2">
        {header.fields?.map(field => {
          const offset = field.offset ?? 0;
          const length = field.length ?? 1;
          const active = selection.activeBytes.some(b => b >= offset && b < offset + length);
          return (
            <button type="button" key={offset} aria-pressed={active}
              className="break-all rounded border p-1 text-left font-mono"
              style={{ borderColor: active ? 'var(--accent)' : 'var(--border)' }}
              onClick={() => onSelect({ regionId: header.id,
                activeBytes: Array.from({ length }, (_, i) => offset + i) })}>
              {field.key} · {field.value}
            </button>
          );
        })}
      </div>
    </section>
  );
}
