import { useId, useMemo } from 'react';
import { findRegionAtOffset, flattenRegions, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { ModelData, Tensor } from './parser';

const checks = [
  ['Header framing', ['HEADER_TOO_LARGE', 'INVALID_HEADER_SIZE', 'INVALID_HEADER', 'INVALID_PADDING', 'TRUNCATED_HEADER', 'TRUNCATED_LENGTH', 'DUPLICATE_NAME']],
  ['Declaration integrity', ['INVALID_DESCRIPTOR', 'INVALID_DTYPE', 'INVALID_SHAPE', 'INVALID_OFFSETS', 'SIZE_MISMATCH', 'OUT_OF_BOUNDS', 'DUPLICATE_FIELD']],
  ['Contiguous coverage', ['BUFFER_HOLE', 'BUFFER_OVERLAP']],
  ['Signatures in gaps', ['EMBEDDED_SIGNATURE']],
  ['Model metadata', ['AUTO_MAP_HOOK', 'INVALID_METADATA']],
] satisfies [string, string[]][];

export function SafeTensorsLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const pattern = useId();
  const data = parsed.data as ModelData;
  const regions = useMemo(() => flattenRegions(parsed.regions), [parsed]);
  const focus = selection.activeBytes[0] ?? selection.hoverByte;
  const selected = (r: ByteRegion) => focus === null ? r.id === selection.regionId : focus >= r.start && focus <= r.end;
  const select = (r: ByteRegion, offset = r.start) => onSelect({ regionId: r.id, activeBytes: [offset] });
  const base = data.dataStart ?? bytes.length;
  const length = bytes.length - base;
  const left = 185, right = 485;
  const x = (offset: number) => left + Math.min(1, offset / (length || 1)) * (right - left);
  const activeRun = data.coverage.find(run => selected(run.region));
  const owns = (t: Tensor, r: ByteRegion) => t.offsets && t.offsets[0] <= r.start - base && r.start - base < t.offsets[1];
  const activeIndex = data.tensors.findIndex(t => selected(t.descriptor) || (activeRun && owns(t, activeRun.region)));
  const page = Math.floor(Math.max(0, activeIndex) / 8) * 8;
  const activeTensor = data.tensors[activeIndex];
  const findings = checks.map(([, codes]) => parsed.diagnostics.filter(d => codes.includes(d.code)));
  const clear = findings.filter((group, i) => !group.length && (i === 0 || data.dataStart !== null)).length;
  const runsByStart = useMemo(() => new Map(data.coverage.map(run => [run.region.start, run.region])), [data.coverage]);
  const rows = data.tensors.slice(page, page + 8);
  const prefix = parsed.regions[0];
  function control(label: string, hot: boolean, action: () => void) {
    return {
      role: 'button', tabIndex: 0, 'aria-label': label, 'aria-pressed': hot, className: 'cursor-pointer',
      onClick: action, onKeyDown: (event: React.KeyboardEvent) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          action();
        }
      },
    };
  }

  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <section aria-label="File framing">
        <h3 className="mb-1 font-semibold">Header length <span className="font-normal text-[var(--muted)]">· uint64 LE</span></h3>
        <div className="flex flex-wrap items-center gap-1 font-mono">
          {Array.from(bytes.subarray(0, 8), (byte, i) => (
            <button key={i} type="button" aria-label={`Length byte ${i}`} aria-pressed={focus === i || (focus === null && selected(prefix))}
              className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-1.5 py-1 aria-pressed:border-[var(--accent)]"
              onClick={() => select(prefix, i)}>{hex2(byte)}</button>
          ))}
          <span>= {data.headerSize ?? 'incomplete'} B</span>
          {parsed.regions[1]?.id === 'header' && (
            <button onClick={() => select(parsed.regions[1])} aria-pressed={selected(parsed.regions[1])}
              className="text-[var(--accent)] underline" type="button">JSON header</button>
          )}
        </div>
      </section>

      {data.dataStart !== null && (
        <section className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-2">
          <h3 className="font-semibold">Tensor storage map <span className="font-normal text-[var(--muted)]">· buffer at {hexOffset(base)}</span></h3>
          <svg viewBox={`0 0 510 ${66 + rows.length * 40}`} role="group" aria-label="Tensor declarations and physical coverage"
            className="block w-full font-mono" fontSize="12" fill="var(--text)">
            <defs>
              <pattern id={pattern} width="5" height="5" patternUnits="userSpaceOnUse">
                <path d="M0 5L5 0" stroke="var(--text)" strokeWidth="1.5" />
              </pattern>
            </defs>
            <text x={left} y="16" fill="var(--muted)">+0</text>
            <text x={right} y="16" textAnchor="end" fill="var(--muted)">+{length} B</text>
            <text x="4" y="40">Buffer coverage</text>
            {data.coverage.map(({ region, kind }) => {
              const hot = selected(region) || Boolean(!activeRun && activeTensor && owns(activeTensor, region));
              const start = x(region.start - base), width = x(region.end + 1 - base) - start;
              return (
                <g key={region.id} {...control(region.summary, hot, () => select(region))}>
                  <title>{region.summary}</title>
                  <rect x={start} y="24" width={width} height="22" fill={regionColorVar(region.colorIndex)}
                    stroke={hot ? 'var(--accent)' : 'var(--surface)'} strokeWidth={hot ? 3 : 1} />
                  {kind !== 'single' && <rect x={start} y="24" width={width} height="22" fill={`url(#${pattern})`} />}
                </g>
              );
            })}
            {rows.map((t, index) => {
              const [start, end] = t.offsets ?? [0, 0];
              const payload = start < end && runsByStart.get(base + start);
              const hot = selected(t.descriptor) || Boolean(activeRun && owns(t, activeRun.region));
              const color = regionColorVar(t.descriptor.colorIndex);
              return (
                <g key={t.descriptor.id} transform={`translate(0 ${60 + index * 40})`}>
                  <g {...control(`Select ${t.name} descriptor`, hot, () => select(t.descriptor))}>
                    <title>{t.name}</title>
                    <rect width="176" height="34" rx="4" stroke={hot ? 'var(--accent)' : 'var(--border)'}
                      fill={`color-mix(in oklab, ${color} ${hot ? 28 : 10}%, var(--surface))`} />
                    <text x="5" y="14">{t.name.length > 21 ? t.name.slice(0, 20) + '…' : t.name || '(unnamed)'}</text>
                    <text x="5" y="28" fontSize="10" fill="var(--muted)">{t.dtype} · {t.shape?.join(' × ').slice(0, 19) || (t.shape ? 'scalar' : '?')}</text>
                  </g>
                  <path d={`M176 17 H${right}`} stroke="var(--border)" />
                  <g {...(payload ? control(`Select ${t.name} payload`, hot, () => select(payload)) : {})}>
                    <title>{t.name} · {t.offsets ? `[${start}, ${end})` : 'invalid offsets'}</title>
                    <rect x={left} width={right - left} height="34" fill="transparent" />
                    {t.offsets && <rect x={x(start)} y="13" width={Math.max(1, x(end) - x(start))} height="8" fill={color} />}
                    {end > length && <path d={`M${right} 10 l9 7 -9 7 Z`} fill="var(--c5)" />}
                    <text x={left} y="33" fontSize="10">{t.offsets ? `[${start}, ${end})` : 'Invalid offsets'}</text>
                  </g>
                </g>
              );
            })}
          </svg>
          {data.tensors.length > 8 && (
            <nav aria-label="Tensor pages" className="flex justify-between">
              <button disabled={!page} onClick={() => select(data.tensors[page - 8].descriptor)}>Previous</button>
              <span>{page + 1}–{page + rows.length} of {data.tensors.length}</span>
              <button disabled={page + 8 >= data.tensors.length} onClick={() => select(data.tensors[page + 8].descriptor)}>Next</button>
            </nav>
          )}
          <p className="font-mono text-[var(--muted)]">{data.coveredBytes - data.sharedBytes} B exclusive · {data.sharedBytes} B shared · {data.holeBytes} B unclaimed</p>
        </section>
      )}

      <section aria-label="Hugging Face security audit" className="space-y-1">
        <h3 className="flex justify-between font-semibold">Hugging Face checkpoint audit <span>{clear}/{checks.length} clear</span></h3>
        {checks.map(([label], i) => {
          const group = findings[i];
          const status = group.length ? 'Review' : i > 0 && data.dataStart === null ? 'Unchecked' : 'Clear';
          return (
            <div key={label} className="border-t border-[var(--border)] py-1">
              <div className="flex justify-between"><span>{label}</span>
                <strong style={{ color: group.length ? 'var(--c5)' : 'var(--muted)' }}>{status}</strong>
              </div>
              {group.map(d => (
                <button key={`${d.code}-${d.start}`} type="button" disabled={d.start === undefined}
                  aria-pressed={focus !== null && d.start !== undefined && focus >= d.start && focus <= d.end!}
                  className="block w-full py-1 text-left text-[var(--muted)] aria-pressed:text-[var(--accent)]"
                  onClick={() => {
                    const region = findRegionAtOffset(regions, d.start!);
                    if (region) select(region, d.start);
                  }}>
                  {d.start !== undefined && <span className="mr-2 font-mono">{hexOffset(d.start)}</span>}{d.message}
                </button>
              ))}
            </div>
          );
        })}
      </section>
    </div>
  );
}
