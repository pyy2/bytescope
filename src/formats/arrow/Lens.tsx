import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { ArrowData } from './parser';

export function ArrowLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const { messages, columns, schemaRegionId } = parsed.data as ArrowData;
  const regions = parsed.regions;
  const offset = selection.activeBytes[0];
  const selected = regions.find(r => r.id === selection.regionId)
    ?? regions.find(r => offset >= r.start && offset <= r.end);
  const active = selected?.start ?? 0;
  const schema = regions.find(r => r.id === schemaRegionId);
  const batch = messages.find(m => m.buffers.length && active >= m.start && active < m.end)
    ?? messages.find(m => m.buffers.length);
  const byId = new Map(regions.map(r => [r.id, r]));
  const select = (r: ByteRegion, byte = r.start) => onSelect({ regionId: r.id, activeBytes: [byte] });
  const bodyLength = batch ? batch.end - batch.body : 0;

  return (
    <section className="space-y-4 text-xs" style={{ color: 'var(--text)' }} aria-label="Arrow IPC inspector">
      <header className="flex items-baseline justify-between gap-2">
        <strong>IPC file map</strong>
        <span className="font-mono text-[var(--muted)]">{bytes.length} B</span>
      </header>
      <svg viewBox="0 0 800 42" width="100%" height="42" preserveAspectRatio="none"
        role="group" aria-label="IPC regions by file offset">
        {regions.map(r => {
          const x = 800 * r.start / bytes.length;
          const width = 800 * (r.end + 1 - r.start) / bytes.length;
          return (
            <rect key={r.id} x={x} width={width} y={selected === r ? 1 : 7}
              height={selected === r ? 40 : 28} rx={1} fill={regionColorVar(r.colorIndex)}
              stroke="var(--surface)" strokeWidth=".8" onClick={() => select(r)} className="cursor-pointer">
              <title>{r.name} · {hexOffset(r.start)}–{hexOffset(r.end)}</title>
            </rect>
          );
        })}
      </svg>
      {regions.length > 0 && (
        <label className="flex gap-3 items-center">
          <span>Region</span>
          <select aria-label="Select IPC region" value={selected?.id ?? ''}
            className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface-2)] p-1"
            onChange={event => {
              const region = byId.get(event.target.value);
              if (region) select(region);
            }}>
            <option value="" disabled>Select a byte range</option>
            {regions.map(r => <option key={r.id} value={r.id}>{hexOffset(r.start)} · {r.name}</option>)}
          </select>
        </label>
      )}
      {selected && <p className="text-[var(--muted)]">{selected.summary}</p>}
      {schema && (
        <div className="space-y-2">
          <h3 className="font-semibold">Schema columns</h3>
          <div className="flex flex-wrap gap-2">
            {columns.map((field, i) => (
              <button type="button" key={i} onClick={() => select(schema, field.offset)}
                aria-pressed={selected === schema && offset === field.offset}
                className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 aria-pressed:border-[var(--accent)]">
                {field.key} <span className="font-mono text-[var(--c2)]">{field.value}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      {batch && (
        <div className="space-y-2">
          <div className="flex justify-between items-baseline">
            <h3 className="font-semibold">Batch buffer alignment</h3>
            <span className="font-mono text-[var(--muted)]">body @ {hexOffset(batch.body)}</span>
          </div>
          <div className="space-y-1 max-h-72 overflow-auto">
            {batch.buffers.map((buffer, i) => {
              const target = byId.get(buffer.target);
              if (!target) return null;
              const byte = buffer.size ? target.start : buffer.descriptor;
              const hot = selected === target && (buffer.size > 0 || offset === byte);
              const color = regionColorVar(buffer.size ? target.colorIndex : 8);
              return (
                <button type="button" key={i} onClick={() => select(target, byte)} aria-pressed={hot}
                  className="w-full grid items-center gap-2 rounded border px-2 py-1.5 text-left"
                  style={{
                    gridTemplateColumns: '4.5em 1fr 8em',
                    borderColor: hot ? 'var(--accent)' : 'var(--border)',
                    background: hot ? `color-mix(in oklab, ${color} 18%, var(--surface))` : 'var(--surface)',
                  }}>
                  <span>Buffer {i}</span>
                  <span className="relative h-3 rounded-sm bg-[var(--surface-2)]"
                    style={bodyLength > 0 && bodyLength <= 512 ? {
                      backgroundImage: 'linear-gradient(to right, var(--border) 1px, transparent 1px)',
                      backgroundSize: `${800 / bodyLength}% 100%`,
                    } : undefined}>
                    <span className="absolute h-full rounded-sm"
                      style={{
                        left: `${100 * buffer.offset / (bodyLength || 1)}%`,
                        width: `${100 * buffer.size / (bodyLength || 1)}%`,
                        minWidth: 1, background: color,
                      }} />
                  </span>
                  <span className="font-mono text-right">
                    +{buffer.offset} · {buffer.size} B
                    {buffer.offset % 8 !== 0 && <span className="block text-[var(--c6)]">off grid</span>}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
