import type { LensProps } from '../../core/types';

export function PdfLens({ parsed, selection, onSelect, bytes }: LensProps) {
  const select = (start: number, id: string) => onSelect({ activeBytes: [start], regionId: id });
  return (
    <section className="space-y-3 text-xs" style={{ color: 'var(--text)' }}>
      <h3 className="font-semibold">{parsed.summary}</h3>
      <svg viewBox="0 0 600 36" width="100%" aria-label="Physical document layout">
        {parsed.regions.map(r => (
          <rect key={r.id} x={600 * r.start / bytes.length}
            width={Math.max(1, 600 * (r.end - r.start + 1) / bytes.length)}
            y={r.category === 'payload' ? 18 : 2} height={r.category === 'payload' ? 14 : 30}
            fill={`var(--c${r.colorIndex})`} stroke={selection.regionId === r.id ? 'var(--text)' : 'var(--surface)'}
            onClick={() => select(r.start, r.id)}>
            <title>{r.name} · {r.start}–{r.end}</title>
          </rect>
        ))}
      </svg>
      <div className="grid grid-cols-2 gap-2">
        {parsed.regions.map(r => {
          const active = selection.regionId === r.id || selection.activeBytes.some(b => b >= r.start && b <= r.end);
          return (
            <button type="button" key={r.id} aria-pressed={active} onClick={() => select(r.start, r.id)}
              className="rounded border p-2 text-left" style={{
                borderColor: active ? 'var(--accent)' : 'var(--border)',
                background: `color-mix(in oklab, var(--c${r.colorIndex}) ${active ? 32 : 10}%, var(--surface-2))`,
              }}>
              <strong>{r.name}</strong>
              <div style={{ color: 'var(--muted)' }}>{r.summary}</div>
              <code>{r.start}–{r.end}</code>
            </button>
          );
        })}
      </div>
      {parsed.diagnostics.map((d, i) => (
        <button type="button" key={i} className="block text-left" onClick={() => {
          const offset = d.start ?? 0;
          onSelect({ activeBytes: bytes.length ? [offset] : [], regionId:
            parsed.regions.find(r => r.start <= offset && offset <= r.end)?.id ?? null });
        }}>{d.message}</button>
      ))}
    </section>
  );
}
