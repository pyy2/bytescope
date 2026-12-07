import { useMemo } from 'react';
import { hexOffset } from '../../core/rangeIndex';
import type { LensProps } from '../../core/types';
import type { PickleData, TraceStep } from './parser';

const panel = 'rounded-md border border-[var(--border)] bg-[var(--surface)]';
const control = 'rounded border border-[var(--border)] px-2 py-1 hover:bg-[var(--surface-2)] disabled:opacity-40';

function stepAt(trace: TraceStep[], offset: number): number {
  let low = 0;
  let high = trace.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (offset < trace[mid].start) high = mid - 1;
    else if (offset > trace[mid].end) low = mid + 1;
    else return mid;
  }
  return -1;
}

function StackChart({ data, index, jump }: {
  data: PickleData;
  index: number;
  jump: (step: number) => void;
}) {
  const { trace, peak } = data;
  const points = useMemo(() => {
    // Preserve short-lived depth spikes when the trace exceeds screen resolution.
    const bucketSize = Math.ceil(trace.length / 240);
    const line: string[] = [];
    for (let i = 0; i < trace.length; i += bucketSize) {
      let max = 0;
      for (let j = i; j < Math.min(i + bucketSize, trace.length); j++) {
        max = Math.max(max, trace[j].after);
      }
      line.push(`${(i / Math.max(1, trace.length - 1)) * 500},${49 - 43 * max / Math.max(1, peak)}`);
    }
    return line.join(' ');
  }, [trace, peak]);
  const x = index * 500 / Math.max(1, trace.length - 1);
  return (
    <div className={`${panel} p-2`}>
      <div className="flex justify-between">
        <strong>Stack depth</strong>
        <span className="text-[var(--muted)]">Peak {peak}</span>
      </div>
      <svg
        aria-label="Stack depth across displayed instructions"
        role="img"
        className="my-1 block h-14 w-full cursor-crosshair bg-[var(--surface-2)]"
        viewBox="0 0 500 52"
        preserveAspectRatio="none"
        onClick={event => {
          const bounds = event.currentTarget.getBoundingClientRect();
          if (bounds.width) jump(Math.round((event.clientX - bounds.left) / bounds.width * (trace.length - 1)));
        }}
      >
        <polygon points={`0,52 ${points} 500,52`} fill="color-mix(in oklab, var(--c3) 16%, transparent)" />
        <polyline points={points} fill="none" stroke="var(--c3)" strokeWidth="2" vectorEffect="non-scaling-stroke" />
        {index >= 0 && <line x1={x} x2={x} y1="0" y2="52" stroke="var(--accent)" strokeDasharray="3 2" />}
      </svg>
      <input
        type="range" className="block w-full" aria-label="Trace instruction"
        min={0} max={trace.length - 1} value={Math.max(0, index)}
        onChange={event => jump(Number(event.currentTarget.value))}
      />
    </div>
  );
}

export function PickleLens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as PickleData;
  const { trace } = data;
  const criticalSteps = useMemo(() => trace.flatMap((op, i) => op.critical ? [i] : []), [trace]);
  if (!trace.length) return <p className="text-sm text-[var(--muted)]">No pickle instructions to display.</p>;

  const region = parsed.regions.find(r => r.id === selection.regionId);
  const offset = region?.start ?? selection.activeBytes[0] ?? selection.hoverByte ?? 0;
  const index = stepAt(trace, offset);
  const op = trace[index];
  const first = Math.max(0, Math.min(index - 3, trace.length - 7));
  function jump(next: number) {
    const target = trace[Math.max(0, Math.min(next, trace.length - 1))];
    const count = Math.min(32, target.end - target.start + 1);
    onSelect({
      regionId: `pickle-${target.start}`,
      activeBytes: Array.from({ length: count }, (_, i) => target.start + i),
      hoverByte: target.start,
    });
  }

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="text-sm font-semibold">VM execution trace</h3>
        <span className="text-[var(--muted)]">
          Protocol {data.protocol}{data.declared ? '' : '+'} · {data.frames} {data.frames === 1 ? 'frame' : 'frames'}
        </span>
      </div>
      <StackChart data={data} index={index} jump={jump} />
      {criticalSteps.length > 0 && (
        <button
          type="button"
          className="w-full rounded-md border border-[var(--c6)] p-2 text-left text-[var(--c6)]"
          style={{ background: 'color-mix(in oklab, var(--c6) 8%, var(--surface))' }}
          onClick={() => jump(criticalSteps.find(i => i > index) ?? criticalSteps[0])}
        >
          <strong>CRITICAL RCE</strong> · {criticalSteps.length} flagged {criticalSteps.length === 1 ? 'instruction' : 'instructions'}
          <span className="float-right">Inspect →</span>
        </button>
      )}
      <div className="flex items-center justify-between">
        <span className="font-medium">{op ? `Instruction ${op.ordinal} of ${data.instructions}` : region?.name ?? 'Outside the instruction stream'}</span>
        <div className="flex gap-1">
          <button type="button" className={control} disabled={index <= 0} onClick={() => jump(index - 1)}>Previous</button>
          <button type="button" className={control} disabled={index === trace.length - 1} onClick={() => jump(index + 1)}>Next</button>
        </div>
      </div>
      <div className="grid gap-2 sm:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className={`${panel} overflow-hidden`}>
          <div className="border-b border-[var(--border)] px-2 py-1.5 font-medium">Instruction tape</div>
          {trace.slice(first, first + 7).map((entry, row) => {
            const active = row + first === index;
            return (
              <button
                type="button" key={entry.start} aria-pressed={active}
                className="flex w-full gap-2 px-2 py-1 text-left font-mono hover:bg-[var(--surface-2)]"
                style={{
                  backgroundColor: active ? 'color-mix(in oklab, var(--accent) 14%, var(--surface))' : undefined,
                  color: entry.critical ? 'var(--c6)' : undefined,
                }}
                onClick={() => jump(first + row)}
              >
                <span className="text-[var(--muted)]">{hexOffset(entry.start)}</span>
                <span className="truncate">{entry.name} {entry.operand}</span>
              </button>
            );
          })}
        </div>
        <div className={`${panel} p-2`}>
          <h4 className="mb-2 flex justify-between font-medium">
            Stack after step <span className="font-mono">{op && `${op.before} → ${op.after}`}</span>
          </h4>
          {op && [...op.top].reverse().map((value, slot) => (
            <button
              type="button" key={slot}
              title={`${value.label} · jump to origin ${hexOffset(value.origin)}`}
              className="mb-1 flex w-full gap-2 rounded border-l-2 border-[var(--c3)] bg-[var(--surface-2)] px-2 py-1 text-left font-mono"
              onClick={() => {
                const source = parsed.regions.find(r => value.origin >= r.start && value.origin <= r.end);
                onSelect({ regionId: source?.id ?? null, activeBytes: [value.origin], hoverByte: value.origin });
              }}
            >
              <span className="text-[var(--muted)]">{op.after - slot - 1}</span>
              <span className="truncate">{value.label}</span>
            </button>
          ))}
          {op && op.after > op.top.length && <span className="text-[var(--muted)]">+ {op.after - op.top.length} below</span>}
          {op?.after === 0 && <span className="text-[var(--muted)]">Empty stack</span>}
          {op && <p className="mt-2 text-[var(--muted)]">{op.memoSize} memo {op.memoSize === 1 ? 'slot' : 'slots'}</p>}
        </div>
      </div>
      {op && (
        <p className="break-words border-t border-[var(--border)] pt-2">
          <strong className="font-mono">{hexOffset(op.start)}–{hexOffset(op.end)}</strong> · {op.effect}
        </p>
      )}
    </div>
  );
}
