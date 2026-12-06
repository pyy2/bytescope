import { useId, useMemo } from 'react';
import type { CSSProperties } from 'react';
import { findRegionAtOffset, flattenRegions, formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { PsdData } from './parser';

function tile(color: string, selected: boolean): CSSProperties {
  return {
    borderColor: selected ? color : 'var(--border)',
    background: selected ? `color-mix(in oklab, ${color} 16%, var(--surface))` : 'var(--surface)',
    color: 'var(--text)',
  };
}

const sectionNames: Record<string, string> = {
  header: 'Header', color: 'Color mode', resources: 'Resources', layers: 'Layers & masks', image: 'Image data',
};

export function PsdLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const data = parsed.data as PsdData;
  const header = data.header;
  const regions = useMemo(() => flattenRegions(parsed.regions), [parsed.regions]);
  const byId = useMemo(() => new Map(regions.map(r => [r.id, r])), [regions]);
  const clipId = useId();
  const gridId = useId();
  const activeOffset = selection.activeBytes[0];
  const selected = byId.get(selection.regionId ?? '')
    ?? findRegionAtOffset(regions, activeOffset ?? 0) ?? parsed.regions[0];
  if (!selected) return <p className="text-xs text-[var(--muted)]">No PSD bytes to inspect.</p>;

  const section = parsed.regions.find(r => r.start <= selected.start && selected.end <= r.end)!;
  const sectionRecords = regions.filter(r => section.start <= r.start && r.end <= section.end);
  const layer = data.layers.find(l => {
    const record = byId.get(l.id)!;
    return (record.start <= selected.start && selected.end <= record.end) || selected.id.startsWith(l.id + '-ch-');
  });

  function select(r: ByteRegion, start = r.start, size = 1) {
    const activeBytes = Array.from({ length: size }, (_, i) => start + i);
    onSelect({ regionId: r.id, activeBytes, hoverByte: start });
  }

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <div>
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="font-semibold">Document sections</h3>
          <span className="font-mono text-[var(--muted)]">{formatByteSize(bytes.length)}</span>
        </div>
        <div className="my-2 flex h-3 overflow-hidden rounded-sm bg-[var(--surface-2)]" aria-hidden="true">
          {parsed.regions.map(r => (
            <div key={r.id} style={{
              width: `${100 * (r.end - r.start + 1) / bytes.length}%`,
              background: regionColorVar(r.colorIndex),
              opacity: r.id === section.id ? 1 : 0.5,
            }} />
          ))}
        </div>
        <nav className="flex flex-wrap gap-1" aria-label="PSD sections">
          {parsed.regions.map(r => (
            <button key={r.id} type="button" className="rounded border px-2 py-1"
              aria-pressed={section.id === r.id} style={tile(regionColorVar(r.colorIndex), section.id === r.id)}
              onClick={() => select(r)}>
              {sectionNames[r.id]}
            </button>
          ))}
        </nav>
      </div>

      {header && header.cols > 0 && header.rows > 0 && (
        <figure className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
          <figcaption className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <strong>Layer bounds</strong>
            <span className="font-mono text-[var(--muted)]">{header.cols} × {header.rows} px · {header.modeName}</span>
          </figcaption>
          <svg viewBox={`0 0 ${header.cols} ${header.rows}`} className="block h-32 w-full"
            aria-label="Layer rectangles in document coordinates">
            <defs>
              <clipPath id={clipId}><rect width={header.cols} height={header.rows} /></clipPath>
              <pattern id={gridId} patternUnits="userSpaceOnUse"
                width={header.cols / 8} height={header.rows / 8}>
                <path d={`M0 ${header.rows / 8} V0 H${header.cols / 8}`}
                  fill="none" stroke="var(--border)" vectorEffect="non-scaling-stroke" />
              </pattern>
            </defs>
            <rect width={header.cols} height={header.rows} fill="var(--surface)" />
            <rect width={header.cols} height={header.rows} fill={`url(#${gridId})`} stroke="var(--border)"
              vectorEffect="non-scaling-stroke" />
            <g clipPath={`url(#${clipId})`}>
              {data.layers.map((l, i) => {
                const hot = layer?.id === l.id;
                const color = regionColorVar(1 + (i + 3) % 8);
                return (
                  <rect key={l.id} x={l.left} y={l.top} width={Math.max(0, l.right - l.left)}
                    height={Math.max(0, l.bottom - l.top)} fill={color}
                    fillOpacity={hot ? 0.48 : l.visible ? 0.2 : 0.04} stroke={hot ? 'var(--accent)' : color}
                    strokeWidth={hot ? 3 : 1.5} strokeDasharray={l.visible ? undefined : '4 2'}
                    vectorEffect="non-scaling-stroke" className="cursor-pointer"
                    onClick={() => select(byId.get(l.id)!)}>
                    <title>{l.name} · ({l.left}, {l.top}) to ({l.right}, {l.bottom})</title>
                  </rect>
                );
              })}
            </g>
          </svg>
          {data.layers.length > 0 && (
            <select aria-label="Inspect a layer" className="mt-2 w-full rounded border px-2 py-1"
              style={tile('var(--c4)', Boolean(layer))} value={layer?.id ?? ''}
              onChange={event => select(byId.get(event.target.value)!)}>
              <option value="" disabled>Choose a layer ({data.layers.length})</option>
              {data.layers.map(l => <option key={l.id} value={l.id}>{l.name} · {l.right - l.left} × {l.bottom - l.top} px</option>)}
            </select>
          )}
        </figure>
      )}

      <div className="space-y-2 rounded border border-[var(--border)] p-3">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <strong>{selected.name}</strong>
          <span className="font-mono text-[var(--muted)]">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
        </div>
        <p>{selected.summary}</p>
        {sectionRecords.length > 1 && (
          <select aria-label="Inspect a record" className="w-full rounded border px-2 py-1"
            style={tile(regionColorVar(section.colorIndex), false)} value={selected.id}
            onChange={event => select(byId.get(event.target.value)!)}>
            {sectionRecords.map(r => <option key={r.id} value={r.id}>{hexOffset(r.start)} · {r.name}</option>)}
          </select>
        )}
        <div className="flex flex-wrap gap-1">
          {selected.fields?.map(f => {
            const start = f.offset!;
            const size = f.length!;
            const hot = activeOffset >= start && activeOffset < start + size;
            return (
              <button type="button" key={start} aria-pressed={hot} onClick={() => select(selected, start, size)}
                className="rounded border px-2 py-1 text-left" style={tile('var(--accent)', hot)}>
                <span className="block text-[var(--muted)]">{f.key}</span>
                <span className="font-mono">{f.value}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
