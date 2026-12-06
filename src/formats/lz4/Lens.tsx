import type { CSSProperties } from 'react';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { LensProps } from '../../core/types';
import { descriptorBits, type Lz4Region } from './parser';

function tileStyle(region: Lz4Region, active: boolean): CSSProperties {
  const color = regionColorVar(region.colorIndex);
  return {
    color: 'var(--text)',
    borderTopColor: color,
    borderTopWidth: 3,
    background: `color-mix(in oklab, ${color} ${active ? 22 : 7}%, var(--surface))`,
    boxShadow: active ? 'inset 0 0 0 1px var(--accent)' : undefined,
  };
}

export function Lz4Lens({ bytes, parsed, selection, onSelect }: LensProps) {
  const regions = parsed.regions as Lz4Region[];
  const selected = regions.find(r => r.id === selection.regionId)
    ?? regions.find(r => r.start <= selection.activeBytes[0] && r.end >= selection.activeBytes[0])
    ?? regions[0];
  if (!selected) return <p className="text-xs text-[var(--muted)]">No frame bytes available.</p>;

  const frame = regions.filter(r => r.frame === selected.frame);
  const headers = frame.filter(r => r.category === 'header' || r.part === 'size' || r.part === 'dict');
  const footers = frame.filter(r => r.block === undefined && !headers.includes(r));
  const blockHeaders = frame.filter(r => r.part === 'word');
  const blockIndex = selected.block ?? 1;
  const block = frame.filter(r => r.block === blockIndex);
  const frames = regions.filter(r => r.part === 'magic');

  function select(region: Lz4Region) {
    const length = region.end - region.start + 1;
    const activeBytes = length <= 8
      ? Array.from({ length }, (_, i) => region.start + i)
      : [region.start];
    onSelect({ regionId: region.id, activeBytes });
  }

  function tile(region: Lz4Region) {
    const active = region.id === selected.id;
    const loc = hexOffset(region.start);
    return (
      <button
        key={region.id}
        type="button"
        aria-pressed={active}
        aria-label={`${region.name} at ${loc}`}
        title={region.summary}
        onClick={() => select(region)}
        style={tileStyle(region, active)}
        className="flex-auto rounded border border-[var(--border)] px-2 py-2 text-left"
      >
        <span className="block font-semibold">{region.name}</span>
        <span className="font-mono text-[var(--muted)]">{loc} · {region.end - region.start + 1} B</span>
        {region.verification && (
          <span className="mt-1 block font-semibold">
            {region.verification === 'verified' && '✓ Verified'}
            {region.verification === 'mismatch' && '× Mismatch'}
            {region.verification === 'unverified' && 'Unverified'}
          </span>
        )}
      </button>
    );
  }

  const diagnostic = parsed.diagnostics.find(d =>
    d.start !== undefined && d.start <= selected.end && (d.end ?? d.start) >= selected.start,
  );
  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-sm font-semibold">LZ4 frame layout</h3>
        {frames.length > 1 && (
          <select
            aria-label="Frame"
            className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-1"
            value={selected.frame}
            onChange={event => select(frames[Number(event.target.value) - 1])}
          >
            {frames.map(r => <option key={r.id} value={r.frame}>Frame {r.frame} · {hexOffset(r.start)}</option>)}
          </select>
        )}
      </div>

      <section className="space-y-2">
        <h4 className="font-semibold">Frame header</h4>
        <div className="flex flex-wrap gap-1">{headers.map(tile)}</div>
        {headers.map(region => {
          if (region.part !== 'flg' && region.part !== 'bd') return null;
          const byte = bytes[region.start];
          const bits = descriptorBits(region.part, byte);
          return (
            <button
              key={region.id}
              type="button"
              aria-label={`Inspect ${region.name} bits`}
              aria-pressed={region.id === selected.id}
              onClick={() => select(region)}
              className="block w-full rounded border border-[var(--border)] px-2 py-2 text-left"
              style={tileStyle(region, region.id === selected.id)}
            >
              <span className="mb-1 block font-semibold">{region.name} <span className="font-mono">{hexOffset(byte, 2)}</span></span>
              <svg viewBox="0 0 320 31" className="block w-full" role="img" aria-label={byte.toString(2).padStart(8, '0')}>
                {bits.map(({ high, low, label, value }) => (
                  <g key={high}>
                    <title>{label} · {value}</title>
                    <rect
                      x={(7 - high) * 40 + 1} y="1" width={(high - low + 1) * 40 - 2} height="28" rx="4"
                      fill={`color-mix(in oklab, ${regionColorVar(region.colorIndex)} 17%, var(--surface-2))`}
                      stroke="var(--border)"
                    />
                  </g>
                ))}
                {Array.from({ length: 8 }, (_, i) => (
                  <text key={i} x={20 + 40 * i} y="21" textAnchor="middle" fontSize="15" fontFamily="monospace" fill="var(--text)">
                    {(byte >>> (7 - i)) & 1}
                  </text>
                ))}
              </svg>
              <span className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-[var(--muted)]">
                {bits.filter(bit => !bit.label.startsWith('Reserved') || bit.value !== '0').map(bit => (
                  <span key={bit.high}>
                    <span className="font-mono">b{bit.high}{bit.low !== bit.high && `–${bit.low}`}</span>
                    {' '}{bit.label} · {bit.value}
                  </span>
                ))}
              </span>
            </button>
          );
        })}
      </section>

      {blockHeaders.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="font-semibold">Data blocks</h4>
            <span className="font-mono">Block {blockIndex} / {blockHeaders.length}</span>
          </div>
          {blockHeaders.length > 1 && blockHeaders.length <= 12 && (
            <div className="flex flex-wrap gap-1">
              {blockHeaders.map(r => (
                <button
                  key={r.id}
                  type="button"
                  aria-label={`Inspect block ${r.block}`}
                  aria-pressed={r.block === blockIndex}
                  title={r.summary}
                  style={tileStyle(r, r.block === blockIndex)}
                  className="flex-1 rounded border border-[var(--border)] px-2 py-1 font-mono"
                  onClick={() => select(r)}
                >
                  #{r.block} {r.fields?.[0]?.value}
                </button>
              ))}
            </div>
          )}
          {blockHeaders.length > 12 && (
            <input
              type="range" min={1} max={blockHeaders.length} value={blockIndex}
              aria-label="Inspect data block" className="w-full accent-[var(--accent)]"
              onChange={event => select(blockHeaders[Number(event.target.value) - 1])}
            />
          )}
          <div className="flex flex-wrap gap-1">{block.map(tile)}</div>
          <p className="font-mono text-[var(--muted)]">{block.find(r => r.category === 'payload')?.summary ?? block[0]?.summary}</p>
        </section>
      )}

      {footers.length > 0 && (
        <section className="space-y-2">
          <h4 className="font-semibold">Frame end</h4>
          <div className="flex flex-wrap gap-1">{footers.map(tile)}</div>
        </section>
      )}

      <div className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-2" aria-live="polite">
        <div className="flex flex-wrap justify-between gap-1">
          <strong>{selected.name}</strong>
          <span className="font-mono">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
        </div>
        <p className="mt-1">{selected.summary}</p>
        {diagnostic && <p className="mt-1 font-medium">{diagnostic.message}</p>}
      </div>
    </div>
  );
}
