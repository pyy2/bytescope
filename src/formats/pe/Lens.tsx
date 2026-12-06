import type { ByteRegion, LensProps } from '../../core/types';
import { hex } from './parser';

export function Lens({ parsed, selection, onSelect }: LensProps) {
  const offset = selection.hoverByte ?? selection.activeBytes[0];
  const current = parsed.regions.find(r => selection.hoverByte === null && r.id === selection.regionId)
    ?? parsed.regions.find(r => offset >= r.start && offset <= r.end);
  function tile(r: ByteRegion) {
    const color = 'var(--c' + r.colorIndex + ')';
    return (
      <button key={r.id} type="button" aria-pressed={current === r}
        className="rounded border p-2 text-left"
        style={{
          color: 'var(--text)', borderColor: current === r ? 'var(--accent)' : color,
          background: 'color-mix(in oklab, ' + color + (current === r ? ' 32%' : ' 9%') + ', var(--surface))',
        }}
        onClick={() => onSelect({ regionId: r.id, activeBytes: [r.start] })}>
        <strong>{r.name}</strong>
        <small className="block font-mono">{hex(r.start)}–{hex(r.end)}</small>
      </button>
    );
  }
  return (
    <section className="space-y-3 text-xs">
      <h3>{parsed.summary}</h3>
      <div className="flex flex-wrap items-center gap-2">
        {parsed.regions.filter(r => !r.id.includes('-')).map(tile)}
      </div>
      {parsed.regions.filter(r => r.id.startsWith('record-')).map(record => {
        const payload = parsed.regions.find(r => r.id === record.id.replace('record-', 'section-'));
        return (
          <div key={record.id} className="flex items-center gap-3">
            {tile(record)}
            <span style={{ color: 'var(--muted)' }}>→ {record.fields?.[1].value} RVA →</span>
            {payload ? tile(payload) : <span>No file bytes</span>}
          </div>
        );
      })}
      {current && <aside className="rounded p-3" style={{ background: 'var(--surface-2)' }}>
        <strong>{current.name}</strong> · {current.summary}
        {current.fields?.map(f => <div key={f.key}>{f.key} <code>{f.value}</code></div>)}
      </aside>}
    </section>
  );
}
