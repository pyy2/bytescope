import { useId } from 'react';
import type { CSSProperties } from 'react';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { ModelData, Tensor } from './parser';

function tint(region: ByteRegion, active: boolean): CSSProperties {
  const color = regionColorVar(region.colorIndex);
  return {
    borderColor: active ? 'var(--accent)' : 'var(--border)',
    background: `color-mix(in oklab, ${color} ${active ? 24 : 8}%, var(--surface))`,
    color: 'var(--text)',
  };
}

export function SafeTensorsLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const pattern = useId().replace(/:/g, '');
  const data = parsed.data as ModelData;
  const base = data.dataStart;
  const length = base === null ? 0 : bytes.length - base;
  const focus = selection.activeBytes[0] ?? selection.hoverByte;
  const framing = parsed.regions.filter(r => r.id === 'length' || r.id === 'header');
  const isSelected = (r: ByteRegion) =>
    r.id === selection.regionId || (focus !== null && focus >= r.start && focus <= r.end);
  const select = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start] });
  const runsByStart = new Map(data.coverage.map(run => [run.region.start, run.region]));
  const activeRun = data.coverage.find(run => isSelected(run.region));
  const activeTensor = data.tensors.find(t => isSelected(t.descriptor));

  function claims(tensor: Tensor, region: ByteRegion) {
    if (!tensor.offsets || base === null) return false;
    const [start, end] = tensor.offsets;
    return start < end && start <= region.start - base && region.start - base < end;
  }

  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <div>
        <h2 className="mb-2 font-semibold">File framing</h2>
        <div className="flex flex-wrap gap-2">
          {framing.map(r => (
            <button key={r.id} type="button" aria-pressed={isSelected(r)}
              onClick={() => select(r)} style={tint(r, isSelected(r))}
              className="flex-1 rounded border px-3 py-2 text-left">
              <span className="block font-semibold">{r.name}</span>
              <span className="font-mono text-[var(--muted)]">
                {r.id === 'length'
                  ? `u64 LE · ${data.headerSize ?? 'incomplete'}`
                  : `${hexOffset(r.start)}–${hexOffset(r.end)}`}
              </span>
            </button>
          ))}
        </div>
      </div>
      {base === null ? (
        <p className="text-[var(--muted)]">{parsed.diagnostics[0]?.message}</p>
      ) : (
        <>
          <section aria-label="Buffer coverage" className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <h3 className="font-semibold">Buffer coverage</h3>
              <span className="font-mono text-[var(--muted)]">file offset {hexOffset(base)}</span>
            </div>
            {length > 0 && (
              <>
                <svg viewBox="0 0 600 38" preserveAspectRatio="none" role="group"
                  aria-label="Tensor ranges in buffer order" className="mt-3 block h-10 w-full">
                  <defs>
                    <pattern id={pattern} width="6" height="6" patternUnits="userSpaceOnUse">
                      <path d="M-1 1L1 -1 M0 6L6 0 M5 7L7 5" stroke="var(--text)" strokeOpacity=".55" />
                    </pattern>
                  </defs>
                  {data.coverage.map(({ region, kind }) => {
                    const x = 600 * (region.start - base) / length;
                    const width = 600 * (region.end + 1 - region.start) / length;
                    const hot = isSelected(region) || Boolean(activeTensor && claims(activeTensor, region));
                    const color = regionColorVar(region.colorIndex);
                    return (
                      <g key={region.id} role="button" tabIndex={0} aria-label={region.summary}
                        aria-pressed={hot} className="cursor-pointer"
                        onClick={() => select(region)}
                        onKeyDown={event => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            select(region);
                          }
                        }}>
                        <title>{region.summary}</title>
                        <rect x={x} y="4" width={width} height="29"
                          fill={`color-mix(in oklab, ${color} ${hot ? 80 : 54}%, var(--surface))`}
                          stroke={hot ? 'var(--accent)' : 'var(--surface)'} strokeWidth={hot ? 3 : 1} />
                        {kind !== 'single' && <rect x={x} y="4" width={width} height="29" fill={`url(#${pattern})`} />}
                        {width >= 68 && (
                          <text x={x + width / 2} y="23" textAnchor="middle" fontSize="12" fill="var(--text)">
                            {kind === 'single' ? `${region.end - region.start + 1} B` : kind}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
                <div className="flex justify-between font-mono text-[var(--muted)]">
                  <span>+0</span><span>+{length} B</span>
                </div>
              </>
            )}
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 font-mono">
              <span>{formatByteSize(data.coveredBytes - data.sharedBytes)} exclusive</span>
              <span>{formatByteSize(data.sharedBytes)} shared</span>
              <span>{formatByteSize(data.holeBytes)} unclaimed</span>
            </div>
            {activeRun && <p className="mt-2">{activeRun.region.summary}</p>}
          </section>
          <section aria-label="Tensor declarations">
            <h3 className="mb-2 font-semibold">Tensor map <span className="font-mono text-[var(--muted)]">({data.tensors.length})</span></h3>
            <div className="max-h-80 space-y-1 overflow-auto">
              {data.tensors.map(tensor => {
                const [start, end] = tensor.offsets ?? [0, 0];
                const payload = start < end ? runsByStart.get(base + start) : undefined;
                const hot = isSelected(tensor.descriptor) || Boolean(activeRun && claims(tensor, activeRun.region));
                return (
                  <div key={tensor.descriptor.id} className="flex items-stretch gap-2 rounded border px-2" style={tint(tensor.descriptor, hot)}>
                    <button type="button" className="min-w-0 flex-1 py-2 text-left"
                      aria-label={`Select ${tensor.name} descriptor`}
                      aria-pressed={hot} onClick={() => select(tensor.descriptor)}>
                      <span className="block break-all font-mono font-semibold">{tensor.name || '(unnamed)'}</span>
                      <span className="text-[var(--muted)]">
                        {tensor.dtype ?? 'Unknown dtype'} · {tensor.shape ? (tensor.shape.join(' × ') || 'scalar') : 'invalid shape'}
                      </span>
                    </button>
                    <button type="button" disabled={!payload} onClick={() => payload && select(payload)}
                      className="shrink-0 self-center rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 font-mono disabled:text-[var(--muted)]"
                      aria-label={`Select ${tensor.name} payload`}>
                      {tensor.offsets ? `[${start}, ${end})` : 'Invalid offsets'}
                      {end > length && <span className="block text-[var(--c5)]">{end - length} B past EOF</span>}
                    </button>
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
