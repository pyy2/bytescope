import type { ReactNode } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { AvifData, ImageItem } from './parser';

const muted = 'text-[var(--muted)]';
const panel = 'rounded-lg border border-[var(--border)] bg-[var(--surface)]';

export function AvifLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as AvifData;
  const offset = selection.activeBytes[0];
  const contains = (r: ByteRegion, p?: number | null) => p != null && p >= r.start && p <= r.end;
  const selected = (r?: ByteRegion) => !!r && (r.id === selection.regionId || contains(r, offset));
  const pick = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start] });
  function related(item: ImageItem) {
    return selected(item.info) || selected(item.location?.region) || selected(item.associations)
      || item.location?.extents.some(e =>
        selected(e.source) || selected(e.payload) || e.payload?.children?.some(r => selected(r)));
  }
  const primary = data.items.find(i => i.id === data.primary?.id);
  const item = data.items.find(related)
    ?? data.items.find(i => i.properties.some(r => selected(r))) ?? primary ?? data.items[0];
  const size = item?.dimensions;
  const meta = parsed.regions.find(r => r.name === 'meta');
  const shown = selection.hoverByte ?? offset;

  function chip(r: ByteRegion, label?: ReactNode) {
    const active = selected(r);
    const color = regionColorVar(r.colorIndex);
    return (
      <button type="button" key={r.id} onClick={() => pick(r)} aria-pressed={active}
        title={`${r.summary} · ${hexOffset(r.start)}–${hexOffset(r.end)}`}
        className="rounded border px-2 py-1 font-mono text-left cursor-pointer"
        style={{
          borderColor: active ? 'var(--accent)' : 'var(--border)',
          background: `color-mix(in oklab, ${color} ${active ? 25 : 9}%, var(--surface))`,
        }}>
        {label ?? r.name}
      </button>
    );
  }

  // The guide lines follow the declared aspect ratio, including portrait images.
  const scale = size ? Math.min(150 / Math.max(1, size.width), 72 / Math.max(1, size.height)) : 0;
  const w = Math.max(1, (size?.width ?? 0) * scale);
  const h = Math.max(1, (size?.height ?? 0) * scale);
  const x = (224 - w) / 2;
  const y = (112 - h) / 2;
  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="HEIF image item inspector">
      <div className={panel + ' p-3 space-y-2'}>
        <div className="flex justify-between items-baseline">
          <h3 className="font-semibold">Container map</h3>
          <span className={'font-mono ' + muted}>{formatByteSize(bytes.length)}</span>
        </div>
        {bytes.length > 0 && (
          <svg viewBox="0 0 600 26" preserveAspectRatio="none" className="block w-full h-7"
            aria-label="Top-level boxes by byte offset">
            {parsed.regions.map(r => (
              <rect key={r.id} x={600 * r.start / bytes.length} y={2}
                width={600 * (r.end - r.start + 1) / bytes.length} height={22}
                fill={regionColorVar(r.colorIndex)} fillOpacity={selected(r) ? 0.95 : 0.58}
                stroke="var(--surface)" onClick={() => pick(r)} className="cursor-pointer">
                <title>{r.name} · {hexOffset(r.start)}–{hexOffset(r.end)}</title>
              </rect>
            ))}
            {shown != null && (
              <line x1={600 * shown / bytes.length} x2={600 * shown / bytes.length}
                y1={0} y2={26} stroke="var(--text)" strokeWidth="2" pointerEvents="none" />
            )}
          </svg>
        )}
        <div className="flex flex-wrap gap-1">
          {parsed.regions.map(r => chip(r, r.name === 'ftyp' && data.brand ? `ftyp · ${data.brand}` : r.name))}
        </div>
        {meta && <div className="flex flex-wrap gap-1 items-center">
          <span className={muted}>meta /</span>
          {meta.children?.map(r => chip(r, r === data.handler ? r.summary : r.name))}
        </div>}
      </div>

      {item ? (
        <div className={panel + ' overflow-hidden'}>
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[var(--surface-2)]">
            <label className="flex items-center gap-2 font-semibold">
              Image item
              <select className="font-mono border border-[var(--border)] rounded bg-[var(--surface)] px-1 py-0.5"
                value={item.id} onChange={event => {
                  const next = data.items.find(i => i.id === Number(event.target.value));
                  const target = next?.info ?? next?.location?.region ?? next?.associations;
                  if (target) pick(target);
                }}>
                {data.items.map(i => <option key={i.id} value={i.id}>#{i.id} · {i.type ?? 'unknown'}</option>)}
              </select>
            </label>
            {data.primary && chip(data.primary.region, `pitm → #${data.primary.id}`)}
          </div>
          <div className="grid sm:grid-cols-2 gap-3 p-3">
            <div>
              <h4 className="font-semibold mb-2">Spatial extents</h4>
              {size ? (
                <button type="button" aria-label={`Select ispe, ${size.width} by ${size.height} pixels`}
                  aria-pressed={selected(size.region)} onClick={() => pick(size.region)}
                  className="block w-full rounded border cursor-pointer bg-[var(--surface-2)]"
                  style={{ borderColor: selected(size.region) ? 'var(--accent)' : 'var(--border)' }}>
                  <svg viewBox="0 0 224 112" className="block mx-auto w-full h-28" aria-hidden="true">
                    <rect x={x} y={y} width={w} height={h} stroke="var(--c4)"
                      fill="color-mix(in oklab, var(--c4) 17%, var(--surface))" />
                    <path d={`M ${x} ${y} l ${w} ${h} M ${x + w} ${y} l ${-w} ${h}`}
                      stroke="var(--c4)" strokeDasharray="2 4" opacity=".65" />
                    <text x={112} y={y - 5} textAnchor="middle" fill="var(--text)" fontSize="10">{size.width} px</text>
                    <text x={x + w + 4} y={60} fill="var(--text)" fontSize="10">{size.height}</text>
                  </svg>
                </button>
              ) : <p className={muted}>No associated spatial extents.</p>}
              <div className="flex flex-wrap gap-1 mt-2">
                {item.associations && chip(item.associations, 'ipma →')}
                {item.properties.map(r => chip(r))}
              </div>
            </div>

            <div className="space-y-2 min-w-0">
              <h4 className="font-semibold">Item payload map</h4>
              {item.location && chip(item.location.region, `iloc · item #${item.id}`)}
              {!item.location?.extents.length && <p className={muted}>No extents recorded for this item.</p>}
              {item.location?.extents.map((extent, i) => {
                const r = extent.payload;
                return (
                  <div key={i} className="border-l-2 border-[var(--c3)] pl-2 space-y-2">
                    <div className="flex flex-wrap gap-1 items-center">
                      {chip(extent.source, `Extent ${i + 1}`)}
                      <span aria-hidden="true" className={muted}>→</span>
                      {r ? chip(r, `${hexOffset(r.start)} · ${formatByteSize(r.end - r.start + 1)}`)
                        : <span>{extent.issue ?? 'Unresolved extent'}</span>}
                    </div>
                    {!!r?.children?.length && (
                      <div>
                        <div className="flex h-2 overflow-hidden rounded-sm my-1" aria-hidden="true">
                          {r.children.map(obu => <span key={obu.id} style={{
                            flexGrow: obu.end - obu.start + 1,
                            background: regionColorVar(obu.colorIndex),
                            opacity: selected(obu) ? 1 : 0.6,
                          }} />)}
                        </div>
                        <div className="flex flex-wrap gap-1">
                          {r.children.map(obu => chip(obu, `${obu.name} · ${obu.end - obu.start + 1} B`))}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      ) : <p className={muted}>No image items could be mapped.</p>}
    </section>
  );
}
