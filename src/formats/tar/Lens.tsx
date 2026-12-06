import type { LensProps } from '../../core/types';

export function TarLens({ parsed, selection, onSelect }: LensProps) {
  const selected = parsed.regions.find(r => r.id === selection.regionId)
    ?? parsed.regions.find(r => selection.activeBytes.some(b => b >= r.start && b <= r.end));
  return (
    <section className="space-y-2 text-xs">
      <h3 className="font-semibold">512-byte block alignment</h3>
      {parsed.regions.map(r => {
        const color = 'var(--c' + r.colorIndex + ')';
        const first = Math.floor(r.start / 512);
        const last = Math.floor(r.end / 512);
        const span = (last - first + 1) * 512;
        return (
          <button key={r.id} type="button" aria-pressed={selected === r}
            onClick={() => onSelect({ regionId: r.id, activeBytes: [r.start] })}
            className="block w-full rounded border p-2 text-left"
            style={{ borderColor: selected === r ? 'var(--accent)' : 'var(--border)',
              background: 'var(--surface)', color: 'var(--text)' }}>
            <strong>{r.name}</strong>
            <span className="float-right font-mono">Block {first}{last > first && '–' + last}</span>
            <svg viewBox="0 0 512 8" preserveAspectRatio="none" className="my-1 h-2 w-full">
              <rect width="512" height="8" fill="var(--surface-2)" />
              <rect x={(r.start % 512) * 512 / span} width={(r.end - r.start + 1) * 512 / span}
                height="8" fill={color} />
            </svg>
            <span style={{ color: 'var(--muted)' }}>Bytes {r.start}–{r.end} · {r.category}</span>
          </button>
        );
      })}
      {selected?.fields?.map(f => (
        <button key={f.key} type="button" className="mr-2 rounded p-1 font-mono"
          style={{ background: 'color-mix(in oklab, var(--accent) 14%, var(--surface))' }}
          onClick={() => onSelect({ regionId: selected.id, activeBytes: [f.offset!] })}>
          {f.key} {f.value}
        </button>
      ))}
    </section>
  );
}
