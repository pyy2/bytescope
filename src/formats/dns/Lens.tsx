import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, hexOffset, regionColorVar } from '../../core/rangeIndex';
import { flagLayout, type DnsData } from './parser';

export function DnsLens({ parsed, selection, onSelect }: LensProps) {
  const { regions } = parsed;
  const header = regions.find(r => r.id === 'header');
  const active = selection.activeBytes;
  const activeRegion = regions.find(r => r.id === selection.regionId)
    ?? findRegionAtOffset(regions, active[0] ?? -1);
  const body = header ? regions.slice(1) : regions;
  const record = activeRegion && activeRegion !== header ? activeRegion : body[0];
  const fields = header?.fields ?? [];
  const pointers = (parsed.data as DnsData).pointers;
  const selected = (start: number, length: number) =>
    active.some(b => b >= start && b < start + length);

  function select(region: ByteRegion, start: number, length = 1) {
    onSelect({ regionId: region.id, activeBytes: Array.from({ length }, (_, i) => start + i) });
  }

  function chip(region: ByteRegion, label: string, start: number, length: number, title?: string) {
    const hot = selected(start, length);
    return (
      <button
        key={label + start}
        type="button"
        title={title ?? `${label} · ${hexOffset(start)}`}
        aria-pressed={hot}
        onClick={() => select(region, start, length)}
        className="rounded border px-2 py-1 text-left break-all font-mono"
        style={{
          borderColor: hot ? 'var(--accent)' : 'var(--border)',
          background: hot ? 'color-mix(in oklab, var(--accent) 20%, var(--surface))' : 'var(--surface-2)',
        }}
      >
        {label}
      </button>
    );
  }

  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      {header && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <strong>{fields.find(f => f.key === 'QR')?.value === '1' ? 'DNS response' : 'DNS query'}</strong>
            {chip(header, 'ID ' + fields[0].value, 0, 2)}
          </div>
          <div className="overflow-x-auto">
            <div className="grid min-w-[390px] gap-px" style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
              {flagLayout.map(({ key, shift, width }) => {
                const flag = fields.find(f => f.key === key)!;
                const offset = flag.offset!;
                const color = shift >= 8 ? 'var(--c2)' : 'var(--c5)';
                return (
                  <button
                    type="button"
                    key={key}
                    aria-label={`${key} ${flag.value}, bit ${shift + width - 1} to ${shift}`}
                    aria-pressed={selected(offset, 1)}
                    onClick={() => select(header, offset)}
                    className="flex flex-col items-center rounded border py-1.5 font-mono"
                    style={{
                      gridColumn: `span ${width}`,
                      borderColor: selected(offset, 1) ? 'var(--accent)' : 'var(--border)',
                      background: `color-mix(in oklab, ${color} ${flag.value === '0' ? 7 : 26}%, var(--surface))`,
                    }}
                  >
                    <small className="text-[var(--muted)]">{width === 1 ? shift : `${shift + width - 1}–${shift}`}</small>
                    <strong>{key}</strong>
                    <span>{flag.value}</span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {fields.filter(f => f.key.endsWith('COUNT')).map(f =>
              chip(header, `${f.key} ${f.value}`, f.offset!, 2))}
          </div>
        </section>
      )}
      {record && (
        <section className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface)] p-3"
          style={{ borderLeft: `3px solid ${regionColorVar(record.colorIndex)}` }}>
          <div className="flex items-center justify-between gap-2">
            <select aria-label="DNS record" value={record.id}
              className="max-w-full rounded bg-[var(--surface-2)] p-1 font-semibold"
              onChange={e => {
                const next = body.find(r => r.id === e.target.value);
                if (next) select(next, next.start);
              }}>
              {body.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
            </select>
            {chip(record, `${hexOffset(record.start)}–${hexOffset(record.end)}`, record.start, 1)}
          </div>
          <p className="break-all font-mono">{record.summary}</p>
          <div className="flex flex-wrap items-center gap-1">
            {record.fields?.map(f => chip(record,
              ['Root', 'Label', 'Pointer'].includes(f.key) ? f.value : `${f.key} ${f.value}`,
              f.offset!, f.length!))}
          </div>
          {pointers.filter(p => p.offset >= record.start && p.offset <= record.end).map(p => {
            const target = findRegionAtOffset(regions, p.target)!;
            return (
              <div key={p.offset} className="flex flex-wrap items-center gap-2">
                {chip(record, `Pointer ${hexOffset(p.offset)}`, p.offset, 2)}
                <svg width="34" height="14" viewBox="0 0 34 14" aria-hidden="true">
                  <path d="M1 7h31m-6-5 6 5-6 5" stroke="var(--accent)" fill="none" />
                </svg>
                {chip(target, `${target.name} · ${hexOffset(p.target)}`, p.target, 1, p.suffix)}
              </div>
            );
          })}
        </section>
      )}
      {!header && !record && <p className="text-[var(--muted)]">{parsed.summary}</p>}
    </div>
  );
}
