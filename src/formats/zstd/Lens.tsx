import { formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { LensProps } from '../../core/types';
import type { ZstdData, ZstdPart } from './parser';

const PAGE_SIZE = 12;

function ByteBits({ part, bytes }: { part: ZstdPart; bytes: Uint8Array }) {
  const word = Array.from(bytes.subarray(part.start, part.end + 1))
    .reverse()
    .map(byte => byte.toString(2).padStart(8, '0'))
    .join('');
  const fields = part.bits ?? [];
  const step = 18;

  return (
    <svg
      className="block w-full max-h-14"
      viewBox={`0 0 ${word.length * step} 32`}
      role="img"
      aria-label={`${part.name} bits, most significant first: ${word}`}
    >
      {Array.from(word, (value, index) => {
        const bit = word.length - index - 1;
        const field = fields.findIndex(f => bit >= f.low && bit <= f.high);
        const color = regionColorVar(field + 1);
        return (
          <g key={bit} transform={`translate(${index * step}, 0)`}>
            <rect x="0.5" y="12" width="17" height="19" rx="2"
              fill={`color-mix(in oklab, ${color} 22%, var(--surface))`} />
            <text x="9" y="9" textAnchor="middle" fontSize="7" fill="var(--muted)">{bit}</text>
            <text x="9" y="26" textAnchor="middle" fontSize="11" fill="var(--text)">{value}</text>
          </g>
        );
      })}
    </svg>
  );
}

export function ZstdLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const { frames } = parsed.data as ZstdData;
  if (!frames.length) return <p className="text-xs text-[var(--muted)]">No frame header available.</p>;

  const offset = selection.activeBytes[0];
  const selected = parsed.regions.find(r => r.id === selection.regionId)
    ?? parsed.regions.find(r => offset >= r.start && offset <= r.end)
    ?? parsed.regions[0];
  const frameIndex = frames.findIndex(f => selected.start <= f.parts[f.parts.length - 1].end);
  const frame = frames[frameIndex];
  const index = frame.parts.findIndex(p => p.id === selected.id);
  const active = frame.parts[index];
  const page = Math.floor(index / PAGE_SIZE) * PAGE_SIZE;
  const visible = frame.parts.slice(page, page + PAGE_SIZE);
  const previous = frame.parts[index - 1];
  const header = active.bits ? active
    : previous?.kind === 'block' ? previous
    : frame.parts.find(p => p.kind === 'descriptor' && p.bits);
  const sample = bytes.subarray(active.start, Math.min(active.end + 1, active.start + 16));
  const activeLength = active.end - active.start + 1;

  function select(part: ZstdPart, start = part.start, length = 1) {
    onSelect({
      regionId: part.id,
      activeBytes: Array.from({ length }, (_, i) => start + i),
    });
  }

  return (
    <section aria-label="Zstandard frame inspector" className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <select
          aria-label="Inspect frame"
          className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1"
          value={frameIndex}
          onChange={event => select(frames[Number(event.target.value)].parts[0])}
        >
          {frames.map((f, i) => (
            <option key={f.start} value={i}>{f.kind} · frame {i + 1} @ {hexOffset(f.start)}</option>
          ))}
        </select>
        <span className="font-mono text-[var(--muted)]">
          {formatByteSize(frame.parts[frame.parts.length - 1].end - frame.start + 1)}
          {frame.kind === 'Zstandard' && ` · ${frame.blockCount} blocks`}
        </span>
      </div>

      <div className="space-y-2">
        <div className="flex justify-between font-mono text-[var(--muted)]">
          <span>{hexOffset(visible[0].start)}</span>
          <span>{hexOffset(visible[visible.length - 1].end)}</span>
        </div>
        <div className="flex h-5 gap-px" aria-label="Stored byte layout">
          {visible.map(part => (
            <button
              key={part.id}
              type="button"
              title={`${part.name} · bytes ${part.start}–${part.end}`}
              aria-label={`Inspect ${part.name} at ${hexOffset(part.start)}`}
              aria-pressed={active.id === part.id}
              onClick={() => select(part)}
              className="min-w-1 rounded-sm cursor-pointer"
              style={{
                flex: `${part.end - part.start + 1} 1 0`,
                background: regionColorVar(part.colorIndex),
                opacity: active.id === part.id ? 1 : 0.55,
              }}
            />
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-1">
          {page > 0 && <button type="button" onClick={() => select(frame.parts[page - 1])}>← Earlier fields</button>}
          {visible.map(part => (
            <button
              key={part.id}
              type="button"
              aria-pressed={part === active}
              className="rounded border px-2 py-1 cursor-pointer"
              style={{
                borderColor: part === active ? 'var(--accent)' : 'var(--border)',
                background: `color-mix(in oklab, ${regionColorVar(part.colorIndex)} ${part === active ? 24 : 9}%, var(--surface))`,
              }}
              onClick={() => select(part)}
            >
              {part.name}
            </button>
          ))}
          {page + visible.length < frame.parts.length && (
            <button type="button" onClick={() => select(frame.parts[page + PAGE_SIZE])}>Later fields →</button>
          )}
        </div>
      </div>

      <div className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-3 space-y-1">
        <div className="flex flex-wrap items-baseline justify-between gap-1">
          <strong>{active.name}</strong>
          <span className="font-mono text-[var(--muted)]">{hexOffset(active.start)}–{hexOffset(active.end)}</span>
        </div>
        <p>{active.summary}</p>
        <div className="font-mono break-words text-[var(--muted)]">
          {Array.from(sample, hex2).join(' ')}{activeLength > sample.length && ' …'}
        </div>
      </div>

      {header?.bits && (
        <div className="rounded border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
          <h3 className="font-semibold">{header.name} bits</h3>
          <ByteBits part={header} bytes={bytes} />
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
            {header.bits.map((field, i) => (
              <button
                type="button"
                key={field.key}
                className="border-l-2 px-2 py-1 text-left cursor-pointer bg-[var(--surface-2)]"
                style={{ borderColor: regionColorVar(i + 1) }}
                onClick={() => select(header, field.offset, field.length)}
              >
                <span className="block text-[var(--muted)]">{field.key}</span>
                <span className="font-mono">{field.value}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
