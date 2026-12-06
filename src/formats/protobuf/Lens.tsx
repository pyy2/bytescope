import type { ByteRegion, LensProps } from '../../core/types';
import { hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';

export function ProtobufLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const { regions } = parsed;
  const active = selection.activeBytes[0];
  const index = regions.findIndex(r =>
    r.id === selection.regionId || (active >= r.start && active <= r.end),
  );
  const current = Math.max(index, 0);
  const region = regions[current];
  if (!region) return <p className="text-xs text-[var(--muted)]">Empty message · 0 fields</p>;

  function choose(r: ByteRegion, offset = r.start) {
    onSelect({ regionId: r.id, activeBytes: [offset] });
  }

  const tagWidth = region.fields?.[0]?.length ?? 0;
  const windowStart = Math.max(0, Math.min(current - 3, regions.length - 7));
  const color = regionColorVar(region.colorIndex);
  const lengthWidth = region.fields?.find(f => f.key === 'Length')?.length ?? 0;
  const valueStart = region.start + tagWidth + lengthWidth;
  const segments = [
    { label: 'Tag', start: region.start, size: tagWidth, tint: 'var(--c1)' },
    { label: 'Length', start: region.start + tagWidth, size: lengthWidth, tint: 'var(--c6)' },
    { label: 'Value', start: valueStart, size: region.end + 1 - valueStart, tint: color },
  ];
  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="Protobuf wire inspector">
      <div className="flex items-center justify-between">
        <strong>Wire sequence</strong>
        <span className="font-mono text-[var(--muted)]">{current + 1} / {regions.length}</span>
      </div>
      <nav aria-label="Field sequence" className="flex flex-wrap items-stretch gap-1">
        {regions.slice(windowStart, windowStart + 7).map(r => {
          const tint = regionColorVar(r.colorIndex);
          return (
            <button key={r.id} type="button" aria-pressed={r.id === regions[index]?.id}
              onClick={() => choose(r)}
              className="rounded border px-2 py-1 text-left"
              style={{
                borderColor: region === r ? 'var(--accent)' : 'var(--border)',
                background: `color-mix(in oklab, ${tint} ${region === r ? 26 : 9}%, var(--surface))`,
              }}>
              <span className="block font-semibold">{r.name}</span>
              <span className="font-mono text-[var(--muted)]">{hexOffset(r.start)}</span>
            </button>
          );
        })}
      </nav>
      <div className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <div className="flex flex-wrap justify-between gap-2">
          <strong>{region.name}</strong>
          <span className="font-mono">{hexOffset(region.start)} – {hexOffset(region.end)}</span>
        </div>
        {tagWidth > 0 && (
          <div className="flex gap-1" aria-label="Encoded field layout">
            {segments.filter(segment => segment.size > 0).map(segment => {
              const selected = active >= segment.start && active < segment.start + segment.size;
              return (
                <button key={segment.label} type="button" onClick={() => choose(region, segment.start)}
                  className="min-w-fit rounded border px-2 py-1.5 text-left"
                  style={{
                    flex: segment.size,
                    background: `color-mix(in oklab, ${segment.tint} 16%, var(--surface))`,
                    borderColor: selected ? 'var(--accent)' : segment.tint,
                  }}>
                  <span className="block">{segment.label}</span>
                  <span className="font-mono">{segment.size} B</span>
                </button>
              );
            })}
          </div>
        )}
        {tagWidth > 0 && (
          <div>
            <div className="mb-1 text-[var(--muted)]">Tag bits · most significant bit first in each byte</div>
            <div className="flex flex-wrap gap-2">
              {Array.from({ length: tagWidth }, (_, i) => {
                const offset = region.start + i;
                const bits = bytes[offset].toString(2).padStart(8, '0');
                return (
                  <button key={offset} type="button" onClick={() => choose(region, offset)}
                    aria-label={`Tag byte ${hex2(bytes[offset])} at ${hexOffset(offset)}`}
                    className="rounded border p-1 font-mono"
                    style={{ borderColor: active === offset ? 'var(--accent)' : 'var(--border)' }}>
                    <span style={{ color: 'var(--muted)' }}>{bits[0]}</span>
                    <span style={{ color }}>{bits.slice(1, i === 0 ? 5 : 8)}</span>
                    {i === 0 && <span style={{ color: 'var(--accent)' }}>{bits.slice(5)}</span>}
                  </button>
                );
              })}
            </div>
            <div className="mt-1 flex flex-wrap gap-3">
              <span style={{ color: 'var(--muted)' }}>Continuation</span>
              <span style={{ color }}>Field number</span>
              <span style={{ color: 'var(--accent)' }}>Wire type</span>
            </div>
          </div>
        )}
        {region.fields?.slice(1).map(field => (
          <button key={field.key} type="button" onClick={() => choose(region, field.offset)}
            className="flex w-full items-baseline justify-between gap-3 border-t border-[var(--border)] py-1 text-left"
            style={{ background: active !== undefined && active >= field.offset! && active < field.offset! + field.length!
              ? 'color-mix(in oklab, var(--accent) 12%, transparent)' : undefined }}>
            <span>{field.key}</span>
            <span className="break-all text-right font-mono">{field.value}</span>
          </button>
        ))}
        {!region.fields && <p>{region.summary}</p>}
      </div>
    </section>
  );
}
