import React, { useMemo } from 'react';
import type { ByteRegion } from '../core/types';
import { findRegionAtOffset, flattenRegions, hexOffset, regionColorVar } from '../core/rangeIndex';

interface EntropyMinimapProps {
  bytes: Uint8Array;
  regions: ByteRegion[];
  activeByte: number | null;
  onJumpOffset: (offset: number) => void;
}

interface SliceBucket {
  start: number;
  end: number;
  entropy: number;
  color: string;
  regionName: string;
}

function sliceEntropy(bytes: Uint8Array, start: number, end: number): number {
  const len = end - start + 1;
  if (len <= 1) return 0;
  const counts = new Uint32Array(256);
  for (let i = start; i <= end; i++) counts[bytes[i]]++;
  let h = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / len;
    h -= p * Math.log2(p);
  }
  return h;
}

export const EntropyMinimap: React.FC<EntropyMinimapProps> = ({
  bytes,
  regions,
  activeByte,
  onJumpOffset,
}) => {
  const sortedRegions = useMemo(() => flattenRegions(regions), [regions]);

  const buckets = useMemo<SliceBucket[]>(() => {
    if (bytes.length === 0) return [];
    const count = Math.min(64, Math.max(1, bytes.length));
    const out: SliceBucket[] = [];
    for (let i = 0; i < count; i++) {
      const start = Math.floor((i * bytes.length) / count);
      const end = Math.max(start, Math.floor(((i + 1) * bytes.length) / count) - 1);
      const mid = (start + end) >>> 1;
      const reg = findRegionAtOffset(sortedRegions, mid) ?? findRegionAtOffset(sortedRegions, start);
      out.push({
        start,
        end,
        entropy: sliceEntropy(bytes, start, end),
        color: reg ? regionColorVar(reg.colorIndex) : 'var(--muted)',
        regionName: reg ? reg.name : 'Unmapped',
      });
    }
    return out;
  }, [bytes, sortedRegions]);

  if (bytes.length === 0) return null;

  const avgEntropy =
    buckets.reduce((acc, b) => acc + b.entropy, 0) / Math.max(1, buckets.length);
  const cursorX =
    activeByte !== null && bytes.length > 0
      ? Math.min(319, Math.max(1, (activeByte / bytes.length) * 320))
      : null;

  return (
    <section
      aria-label="File entropy and region minimap"
      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 space-y-1.5"
    >
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold tracking-wide uppercase">Entropy &amp; Region Minimap</span>
        <span className="font-mono text-[var(--muted)]">
          avg {avgEntropy.toFixed(2)} bits/B · click to jump
        </span>
      </div>

      <svg
        role="img"
        aria-label="File entropy and region minimap"
        viewBox="0 0 320 44"
        className="w-full h-11 block rounded bg-[var(--surface-2)] border border-[var(--border)]"
      >
        {buckets.map((b, i) => {
          const w = 320 / buckets.length;
          const x = i * w;
          const h = Math.max(4, (b.entropy / 8) * 34);
          const y = 42 - h;
          return (
            <g
              key={i}
              onClick={() => onJumpOffset(b.start)}
              className="cursor-pointer"
            >
              <title>
                {`${hexOffset(b.start)}–${hexOffset(b.end)} · ${b.regionName} · ${b.entropy.toFixed(2)} bits/B`}
              </title>
              <rect x={x} y={0} width={Math.max(1, w)} height={44} fill="transparent" />
              <rect
                x={x + 0.4}
                y={y}
                width={Math.max(1, w - 0.8)}
                height={h}
                rx="1"
                fill={b.color}
                opacity="0.82"
              />
            </g>
          );
        })}
        {cursorX !== null && (
          <line
            x1={cursorX}
            y1={0}
            x2={cursorX}
            y2={44}
            stroke="var(--text)"
            strokeWidth="1.5"
          />
        )}
      </svg>
    </section>
  );
};
