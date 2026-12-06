import type { ByteRegion, LensProps } from '../../core/types';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { GlbData } from './parser';

interface ByteMapProps {
  title: string;
  regions: ByteRegion[];
  start: number;
  stop: number;
  selected?: ByteRegion;
  select: (region: ByteRegion) => void;
}

function ByteMap({ title, regions, start, stop, selected, select }: ByteMapProps) {
  if (stop <= start) return null;
  return (
    <section className="space-y-1">
      <div className="flex justify-between gap-2">
        <h3 className="font-semibold">{title}</h3>
        <span className="font-mono text-[var(--muted)]">{formatByteSize(stop - start)}</span>
      </div>
      <svg viewBox="0 0 600 30" preserveAspectRatio="none" className="h-8 w-full rounded"
        role="group" aria-label={title}>
        {regions.map(region => {
          const x = (region.start - start) * 600 / (stop - start);
          const width = (region.end + 1 - region.start) * 600 / (stop - start);
          const active = selected?.id === region.id;
          return (
            <rect key={region.id} x={x} y={active ? 1 : 5} width={width} height={active ? 28 : 20}
              fill={regionColorVar(region.colorIndex)} stroke={active ? 'var(--text)' : 'var(--surface)'}
              strokeWidth={active ? 2 : Math.min(1, width / 5)} role="button" tabIndex={0}
              aria-label={region.name} aria-pressed={active} className="cursor-pointer"
              onClick={() => select(region)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  select(region);
                }
              }}>
              <title>{region.name} · {region.end - region.start + 1} B · {hexOffset(region.start)}</title>
            </rect>
          );
        })}
      </svg>
      <div className="flex justify-between font-mono text-[10px] text-[var(--muted)]">
        <span>{hexOffset(start)}</span><span>{hexOffset(stop - 1)}</span>
      </div>
    </section>
  );
}

export function GlbLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as GlbData;
  const regions = parsed.regions;
  const offset = selection.activeBytes[0];
  const selected = regions.find(r => r.id === selection.regionId)
    ?? regions.find(r => r.start <= offset && offset <= r.end);
  const select = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start] });
  const json = regions.find(r => r.name === 'Scene JSON');
  const bin = data.bin;
  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <ByteMap title="Container layout" regions={regions} start={0} stop={bytes.length}
        selected={selected} select={select} />
      {data.scene && json && (
        <button type="button" aria-label="Inspect scene JSON" aria-pressed={selected === json}
          onClick={() => select(json)} className="grid w-full grid-cols-4 rounded border p-2 text-left"
          style={{
            borderColor: selected === json ? 'var(--accent)' : 'var(--border)',
            background: 'color-mix(in oklab, var(--c2) 9%, var(--surface))',
          }}>
          {Object.entries(data.scene).map(([label, count]) => (
            <span key={label} className="px-1">
              <strong className="block font-mono text-base">{count}</strong>
              <span className="text-[var(--muted)]">{label}</span>
            </span>
          ))}
        </button>
      )}
      {bin && <ByteMap title="BIN allocation" start={bin.start} stop={bin.stop}
        regions={regions.filter(r => r.start >= bin.start && r.end < bin.stop)}
        selected={selected} select={select} />}
      <div className="max-h-52 overflow-auto rounded border border-[var(--border)] bg-[var(--surface)]">
        {regions.map(r => (
          <button key={r.id} type="button" aria-pressed={selected === r} onClick={() => select(r)}
            className="flex w-full items-center gap-2 px-2 py-1.5 text-left"
            style={{ background: selected === r
              ? `color-mix(in oklab, ${regionColorVar(r.colorIndex)} 20%, var(--surface-2))`
              : 'transparent' }}>
            <span className="h-2 w-2 rounded-sm" style={{ background: regionColorVar(r.colorIndex) }} />
            <span>{r.name}</span>
            <span className="ml-auto font-mono text-[var(--muted)]">{formatByteSize(r.end - r.start + 1)}</span>
          </button>
        ))}
      </div>
      {selected && (
        <div aria-live="polite" className="space-y-1 rounded bg-[var(--surface-2)] p-2">
          <strong>{selected.name}</strong>
          <span className="ml-2 font-mono">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
          <p>{selected.summary}</p>
        </div>
      )}
    </div>
  );
}
