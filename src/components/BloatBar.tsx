import React from 'react';
import type { BloatSlice } from '../core/types';
import { formatByteSize, regionColorVar } from '../core/rangeIndex';

interface BloatBarProps {
  slices: BloatSlice[];
  totalBytes: number;
  selectedRegionId: string | null;
  onSelectRegion: (regionId: string) => void;
}

export const BloatBar: React.FC<BloatBarProps> = ({
  slices,
  totalBytes,
  selectedRegionId,
  onSelectRegion,
}) => {
  if (totalBytes <= 0 || slices.length === 0) return null;

  return (
    <section
      aria-label="Byte budget breakdown"
      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2"
    >
      <div className="flex items-center justify-between text-xs">
        <h2 className="font-semibold tracking-wide uppercase">Byte Budget</h2>
        <span className="font-mono text-[var(--muted)]">{formatByteSize(totalBytes)} total</span>
      </div>

      <div className="flex h-3 w-full rounded overflow-hidden bg-[var(--surface-2)] border border-[var(--border)]">
        {slices.map((slice, idx) => {
          const pct = Math.max(0.5, (slice.bytes / totalBytes) * 100);
          const isSelected = Boolean(slice.regionId && slice.regionId === selectedRegionId);
          return (
            <button
              key={`${slice.label}-${idx}`}
              type="button"
              onClick={() => slice.regionId && onSelectRegion(slice.regionId)}
              style={{
                width: `${pct}%`,
                backgroundColor: regionColorVar(slice.colorIndex),
                opacity: !selectedRegionId || isSelected ? 1 : 0.45,
              }}
              className="h-full cursor-pointer transition-opacity"
              aria-label={`${slice.label}: ${formatByteSize(slice.bytes)} (${((slice.bytes / totalBytes) * 100).toFixed(1)}%)`}
            />
          );
        })}
      </div>

      <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs">
        {slices.map((slice, idx) => {
          const pct = ((slice.bytes / totalBytes) * 100).toFixed(1);
          return (
            <button
              key={`legend-${slice.label}-${idx}`}
              type="button"
              onClick={() => slice.regionId && onSelectRegion(slice.regionId)}
              className="inline-flex items-center gap-1.5 text-left cursor-pointer hover:underline"
            >
              <span
                className="inline-block w-2.5 h-2.5 rounded-sm shrink-0"
                style={{ backgroundColor: regionColorVar(slice.colorIndex) }}
                aria-hidden="true"
              />
              <span>{slice.label}</span>
              <span className="font-mono text-[var(--muted)]">
                {formatByteSize(slice.bytes)} ({pct}%)
              </span>
            </button>
          );
        })}
      </div>
    </section>
  );
};
