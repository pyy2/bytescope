import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { ByteRegion, SelectionState } from '../core/types';
import {
  asciiChar,
  findRegionAtOffset,
  flattenRegions,
  hex2,
  hexOffset,
  regionColorVar,
} from '../core/rangeIndex';

interface HexViewportProps {
  bytes: Uint8Array;
  regions: ByteRegion[];
  selection: SelectionState;
  onSelect: (next: Partial<SelectionState>) => void;
  modifiedOffsets?: ReadonlySet<number>;
  onEditByte?: (offset: number, newValue: number) => void;
  resetKey?: number;
}

const BYTES_PER_ROW = 16;
const ROW_HEIGHT = 26;
const OVERSCAN = 6;
const VIEWPORT_HEIGHT = 360;

export const HexViewport: React.FC<HexViewportProps> = ({
  bytes,
  regions,
  selection,
  onSelect,
  modifiedOffsets,
  onEditByte,
  resetKey,
}) => {
  const scrollRef = useRef<HTMLDivElement>(null);
  const patchInputRef = useRef<HTMLInputElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [jumpText, setJumpText] = useState('');
  const [patchText, setPatchText] = useState('');

  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [resetKey]);

  const selectedByteIdx = selection.activeBytes[0] ?? null;

  useEffect(() => {
    if (selectedByteIdx !== null && selectedByteIdx >= 0 && selectedByteIdx < bytes.length) {
      setPatchText(hex2(bytes[selectedByteIdx]));
    } else {
      setPatchText('');
    }
  }, [selectedByteIdx, bytes]);

  const sortedRegions = useMemo(() => flattenRegions(regions), [regions]);
  const totalRows = Math.max(1, Math.ceil(bytes.length / BYTES_PER_ROW));
  const totalHeight = totalRows * ROW_HEIGHT;

  const activeByteSet = useMemo(() => new Set(selection.activeBytes), [selection.activeBytes]);

  // Auto-scroll when selection jumps to a byte outside the visible window
  useEffect(() => {
    const targetByte =
      selection.activeBytes.length > 0
        ? selection.activeBytes[0]
        : selection.regionId
          ? sortedRegions.find((r) => r.id === selection.regionId)?.start ?? null
          : null;
    if (targetByte === null || !scrollRef.current) return;

    const targetRow = Math.floor(targetByte / BYTES_PER_ROW);
    const targetTop = targetRow * ROW_HEIGHT;
    const el = scrollRef.current;
    if (targetTop < el.scrollTop || targetTop + ROW_HEIGHT > el.scrollTop + VIEWPORT_HEIGHT) {
      el.scrollTop = Math.max(0, targetTop - VIEWPORT_HEIGHT / 3);
      setScrollTop(el.scrollTop);
    }
  }, [selection.regionId, selection.activeBytes, sortedRegions]);

  const maxScrollTop = Math.max(0, totalHeight - VIEWPORT_HEIGHT);
  const effectiveScrollTop = Math.min(scrollTop, maxScrollTop);
  const startRow = Math.max(0, Math.floor(effectiveScrollTop / ROW_HEIGHT) - OVERSCAN);
  const visibleCount = Math.ceil(VIEWPORT_HEIGHT / ROW_HEIGHT) + OVERSCAN * 2;
  const endRow = Math.min(totalRows - 1, startRow + visibleCount);

  const handleJump = (e: React.FormEvent) => {
    e.preventDefault();
    const cleaned = jumpText.trim().replace(/^0x/i, '');
    const parsed = Number.parseInt(cleaned, 16);
    if (Number.isNaN(parsed) || parsed < 0 || parsed >= bytes.length) return;
    const reg = findRegionAtOffset(sortedRegions, parsed);
    onSelect({
      regionId: reg?.id ?? null,
      activeBytes: [parsed],
      hoverByte: parsed,
    });
  };

  const handlePatch = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onEditByte || selectedByteIdx === null || selectedByteIdx < 0 || selectedByteIdx >= bytes.length) return;
    const cleaned = patchText.trim().replace(/^0x/i, '');
    if (!/^[0-9a-fA-F]{1,2}$/.test(cleaned)) return;
    const val = Number.parseInt(cleaned, 16);
    if (!Number.isNaN(val) && val >= 0 && val <= 255) {
      onEditByte(selectedByteIdx, val);
    }
  };

  const rows: React.ReactNode[] = [];
  for (let row = startRow; row <= endRow; row++) {
    const base = row * BYTES_PER_ROW;
    const rowLen = Math.min(BYTES_PER_ROW, bytes.length - base);
    const byteButtons: React.ReactNode[] = [];
    const asciiSpans: React.ReactNode[] = [];

    for (let col = 0; col < BYTES_PER_ROW; col++) {
      if (col >= rowLen) {
        byteButtons.push(<span key={col} className="w-[22px] inline-block" />);
        asciiSpans.push(<span key={col} className="w-[8px] inline-block" />);
        continue;
      }
      const idx = base + col;
      const b = bytes[idx];
      const reg = findRegionAtOffset(sortedRegions, idx);
      const isSelectedRegion = Boolean(reg && reg.id === selection.regionId);
      const isExact = activeByteSet.has(idx);
      const isModified = Boolean(modifiedOffsets?.has(idx));
      const tintClass = reg ? `region-tint-${reg.colorIndex}` : '';

      byteButtons.push(
        <button
          key={col}
          type="button"
          onClick={() =>
            onSelect({
              regionId: reg?.id ?? null,
              activeBytes: [idx],
              hoverByte: idx,
            })
          }
          onDoubleClick={() => {
            onSelect({
              regionId: reg?.id ?? null,
              activeBytes: [idx],
              hoverByte: idx,
            });
            setPatchText(hex2(b));
            patchInputRef.current?.focus();
            patchInputRef.current?.select();
          }}
          onMouseEnter={() =>
            onSelect({
              hoverByte: idx,
            })
          }
          className={`w-[22px] h-[22px] text-center rounded font-mono text-xs leading-[22px] cursor-pointer ${tintClass}`}
          style={{
            opacity: !selection.regionId || isSelectedRegion || isExact ? 1 : 0.48,
            outline: isExact ? '2px solid var(--text)' : undefined,
            outlineOffset: isExact ? '-1px' : undefined,
            borderBottom: isModified ? '2px solid var(--c5)' : undefined,
          }}
          aria-label={`Offset ${hexOffset(idx)} value 0x${hex2(b)}${reg ? ` ${reg.name}` : ''}${isModified ? ' (modified)' : ''}`}
        >
          {hex2(b)}
        </button>,
      );

      asciiSpans.push(
        <span
          key={col}
          className="w-[8px] inline-block text-center"
          style={{ color: reg ? regionColorVar(reg.colorIndex) : 'var(--muted)' }}
        >
          {asciiChar(b)}
        </span>,
      );
    }

    rows.push(
      <div
        key={row}
        className="absolute left-0 right-0 flex items-center gap-2 px-2 font-mono text-xs"
        style={{ top: row * ROW_HEIGHT, height: ROW_HEIGHT }}
      >
        <span className="w-12 shrink-0 text-[var(--muted)] tabular-nums">
          {hexOffset(base, 4).slice(2)}
        </span>
        <div className="flex items-center gap-0.5 shrink-0">{byteButtons}</div>
        <div className="ml-auto flex items-center shrink-0 text-[var(--muted)]" aria-hidden="true">
          {asciiSpans}
        </div>
      </div>,
    );
  }

  return (
    <section
      aria-label="Synchronized hex and ASCII byte map"
      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] overflow-hidden"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border)] bg-[var(--surface-2)]">
        <div className="flex items-center gap-2">
          <h2 className="text-xs font-semibold tracking-wide uppercase">Hex &amp; ASCII Map</h2>
          <span className="text-xs font-mono text-[var(--muted)]">
            {bytes.length.toLocaleString()} bytes
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          {onEditByte && (
            <form onSubmit={handlePatch} className="flex items-center gap-1.5">
              <label htmlFor="patch-byte-input" className="text-xs text-[var(--muted)] font-mono">
                {selectedByteIdx !== null ? `Patch ${hexOffset(selectedByteIdx)}` : 'Patch byte'}
              </label>
              <input
                ref={patchInputRef}
                id="patch-byte-input"
                type="text"
                maxLength={4}
                disabled={selectedByteIdx === null}
                value={patchText}
                onChange={(e) => setPatchText(e.target.value)}
                placeholder="FF"
                className="w-12 px-1.5 py-0.5 text-xs font-mono rounded border border-[var(--border)] bg-[var(--surface)] disabled:opacity-50"
              />
              <button
                type="submit"
                disabled={selectedByteIdx === null}
                className="px-2 py-0.5 text-xs font-medium rounded border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] cursor-pointer disabled:opacity-50"
              >
                Apply
              </button>
            </form>
          )}
          <form onSubmit={handleJump} className="flex items-center gap-1.5">
            <label htmlFor="hex-jump-input" className="text-xs text-[var(--muted)]">
              Jump hex
            </label>
            <input
              id="hex-jump-input"
              type="text"
              value={jumpText}
              onChange={(e) => setJumpText(e.target.value)}
              placeholder="0x2C"
              className="w-20 px-2 py-0.5 text-xs font-mono rounded border border-[var(--border)] bg-[var(--surface)]"
            />
          </form>
        </div>
      </div>

      <div
        ref={scrollRef}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onMouseLeave={() => onSelect({ hoverByte: null })}
        className="relative overflow-auto select-none"
        style={{ height: VIEWPORT_HEIGHT }}
      >
        <div className="relative min-w-[540px]" style={{ height: totalHeight }}>
          {rows}
        </div>
      </div>
    </section>
  );
};
