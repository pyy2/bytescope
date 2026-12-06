import type { LensProps } from '../../core/types';

export function Lens({ parsed, bytes, selection, onSelect }: LensProps) {
  return (
    <section className="space-y-3 text-xs" aria-label="Mach-O file layout">
      <h3 className="font-semibold">{parsed.summary}</h3>
      <div className="grid gap-1">
        {parsed.regions.map(region => {
          const color = 'var(--c' + region.colorIndex + ')';
          const hot = selection.regionId === region.id || selection.activeBytes.some(
            byte => byte >= region.start && byte <= region.end
          );
          return (
            <button key={region.id} type="button" aria-pressed={hot}
              onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}
              className="grid gap-1 rounded border p-2 text-left"
              style={{
                color: 'var(--text)', borderColor: hot ? 'var(--accent)' : 'var(--border)',
                background: hot ? 'color-mix(in oklab, var(--accent) 18%, var(--surface))' : 'var(--surface)',
              }}>
              <span className="flex flex-wrap justify-between gap-2">
                <strong>{region.name}</strong>
                <code>0x{region.start.toString(16)}–0x{region.end.toString(16)}</code>
              </span>
              <span style={{ color: 'var(--muted)' }}>{region.summary}</span>
              <svg viewBox="0 0 100 3" preserveAspectRatio="none" width="100%" height="5" aria-hidden="true">
                <rect width="100" height="3" fill="var(--surface-2)" />
                <rect x={100 * region.start / bytes.length} height="3" fill={color}
                  width={Math.max(0.3, 100 * (region.end - region.start + 1) / bytes.length)} />
              </svg>
              {hot && region.fields?.map(field => (
                <span key={field.key}>{field.key} <code>{field.value}</code></span>
              ))}
            </button>
          );
        })}
      </div>
    </section>
  );
}
