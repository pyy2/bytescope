import type { ByteRegion, LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { Capture } from './parser';

const pageSize = 8;

export function PcapLens({ parsed, selection, onSelect }: LensProps) {
  const { packets, order } = parsed.data as Capture;
  const at = selection.activeBytes[0];
  const selected = parsed.regions.find(r => r.id === selection.regionId)
    ?? parsed.regions.find(r => at >= r.start && at <= r.end);
  const packet = packets.find(p => p.layers.some(r => r === selected)) ?? packets[0];
  const page = packet ? Math.floor((packet.number - 1) / pageSize) : 0;
  const visible = packets.slice(page * pageSize, (page + 1) * pageSize);
  const times = visible.map(p => p.timeUs);
  const first = Math.min(...times);
  const last = Math.max(...times);
  const global = parsed.regions[0];
  const select = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start] });

  function layerButton(r: ByteRegion) {
    const active = r === selected;
    const color = regionColorVar(r.colorIndex);
    return (
      <button type="button" key={r.id} aria-pressed={active} onClick={() => select(r)}
        className="rounded border px-2 py-1 text-left"
        style={{
          borderColor: active ? 'var(--accent)' : 'var(--border)',
          background: `color-mix(in oklab, ${color} ${active ? 30 : 10}%, var(--surface))`,
        }}>
        <strong>{r.name}</strong>
        <span className="block font-mono text-[var(--muted)]">{hexOffset(r.start)}–{hexOffset(r.end)}</span>
      </button>
    );
  }

  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex items-center justify-between gap-2">
        {global && layerButton(global)}
        <span>{order} {order && '· µs resolution'}</span>
      </div>
      {packet && (
        <>
          <div className="flex items-center justify-between gap-2">
            <h3 className="font-semibold">Packet timeline</h3>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Previous packets" disabled={!page}
                onClick={() => select(packets[(page - 1) * pageSize].layers[0])}>‹</button>
              <span>{visible[0].number}–{visible[visible.length - 1].number} of {packets.length}</span>
              <button type="button" aria-label="Next packets" disabled={(page + 1) * pageSize >= packets.length}
                onClick={() => select(packets[(page + 1) * pageSize].layers[0])}>›</button>
            </div>
          </div>
          <svg viewBox={`0 0 400 ${visible.length * 26 + 26}`} width="100%"
            aria-label="Packet arrival times in microseconds from earliest visible timestamp"
            className="rounded bg-[var(--surface-2)] font-mono">
            <text x="112" y="15" fontSize="10" fill="var(--muted)">0 µs</text>
            <text x="390" y="15" textAnchor="end" fontSize="10" fill="var(--muted)">{last - first} µs</text>
            {visible.map((p, i) => {
              const y = 36 + i * 26;
              const x = 116 + 270 * (p.timeUs - first) / (last - first || 1);
              const active = p.layers.some(r => r === selected);
              const color = p.protocol === 'TCP' ? 'var(--c5)' : p.protocol === 'UDP' ? 'var(--c6)' : 'var(--c3)';
              return (
                <g key={p.number} role="button" tabIndex={0} aria-pressed={active}
                  aria-label={`Packet ${p.number}, ${p.protocol}, ${p.captured} bytes`}
                  onClick={() => select(p.layers[0])}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      select(p.layers[0]);
                    }
                  }} style={{ cursor: 'pointer' }}>
                  <title>{p.layers[0].summary} · {p.captured} B captured</title>
                  <rect x="0" y={y - 13} width="400" height="25"
                    fill={active ? 'color-mix(in oklab, var(--accent) 15%, var(--surface))' : 'transparent'} />
                  <text x="7" y={y + 4} fontSize="11" fill="var(--text)">#{p.number} {p.protocol}</text>
                  <line x1="116" y1={y} x2="386" y2={y} stroke="var(--border)" />
                  <circle cx={x} cy={y} r="5" fill={color} stroke={active ? 'var(--accent)' : color} />
                </g>
              );
            })}
          </svg>
          <div className="flex flex-wrap justify-between gap-2">
            <strong>Packet #{packet.number}</strong>
            <span>{packet.captured} B captured / {packet.original} B on wire</span>
          </div>
          <div className="flex flex-wrap gap-1">{packet.layers.map(layerButton)}</div>
        </>
      )}
      {selected && (
        <div className="rounded border border-[var(--border)] bg-[var(--surface)] p-2">
          <strong>{selected.name}</strong> · {selected.summary}
          <div className="mt-1 flex flex-wrap gap-1">
            {selected.fields?.map(f => (
              <button key={f.key} type="button" className="rounded px-2 py-1 font-mono"
                style={{ background: at !== undefined && at >= f.offset! && at < f.offset! + f.length!
                  ? 'color-mix(in oklab, var(--accent) 20%, var(--surface))' : 'var(--surface-2)' }}
                onClick={() => onSelect({ regionId: selected.id,
                  activeBytes: Array.from({ length: f.length! }, (_, i) => f.offset! + i) })}>
                {f.key} · {f.value}
              </button>
            ))}
          </div>
        </div>
      )}
      {!global && <p>{parsed.summary}</p>}
    </section>
  );
}
