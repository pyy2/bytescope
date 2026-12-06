import type { ReactNode } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, hexOffset, regionColorVar } from '../../core/rangeIndex';
import { BLOCK } from './parser';

const pageBlocks = 8;
const rowHeight = 22;
const gutter = 80;
const viewWidth = gutter + BLOCK + 2;
const surface = 'var(--surface-2)';

interface TargetProps {
  label: string;
  selected: boolean;
  activate: () => void;
  children: ReactNode;
}

function Target({ label, selected, activate, children }: TargetProps) {
  return (
    <g role="button" tabIndex={0} aria-label={label} aria-pressed={selected}
      style={{ cursor: 'pointer' }} onClick={activate}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          activate();
        }
      }}>
      <title>{label}</title>
      {children}
    </g>
  );
}

export function TarLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const { regions } = parsed;
  if (!regions.length) return <p className="text-xs text-[var(--muted)]">No archive blocks to inspect.</p>;
  const selected = regions.find(r => r.id === selection.regionId)
    ?? findRegionAtOffset(regions, selection.activeBytes[0] ?? 0) ?? regions[0];
  const within = (n: number | null | undefined) => n != null && n >= selected.start && n <= selected.end;
  const offset = within(selection.activeBytes[0]) ? selection.activeBytes[0]
    : within(selection.hoverByte) ? selection.hoverByte! : selected.start;
  const blocks = Math.ceil(bytes.length / BLOCK);
  const firstBlock = Math.floor(offset / (pageBlocks * BLOCK)) * pageBlocks;
  const rows = Math.min(pageBlocks, blocks - firstBlock);
  const pageStart = firstBlock * BLOCK;
  const visible = regions.filter(r => r.start < pageStart + rows * BLOCK && r.end >= pageStart);
  const issues = parsed.diagnostics.filter(d =>
    d.start !== undefined && d.start >= pageStart && d.start < pageStart + rows * BLOCK);
  let header: ByteRegion | undefined = selected;
  // A member has at most two regions after its header: payload and alignment.
  if (selected.category === 'metadata' || (selected.category === 'payload' && selected.name === 'File data') ||
      (selected.category === 'padding' && selected.name === 'Block padding')) {
    const i = regions.indexOf(selected);
    header = [regions[i - 1], regions[i - 2]].find(r => r?.category === 'header');
  }
  const fields = header?.fields;
  const field = fields?.find(f => offset >= f.offset! && offset < f.offset! + f.length!);
  function select(region: ByteRegion, start: number, count = 1) {
    onSelect({ regionId: region.id, activeBytes: Array.from({ length: count }, (_, i) => start + i) });
  }
  function jump(block: number) {
    const start = block * BLOCK;
    const region = findRegionAtOffset(regions, start);
    if (region) select(region, start);
  }
  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Archive block map</h3>
        <div className="flex items-center gap-2">
          <button type="button" aria-label="Previous eight blocks" disabled={!firstBlock}
            className="rounded border border-[var(--border)] px-2 disabled:opacity-40"
            onClick={() => jump(firstBlock - pageBlocks)}>←</button>
          <span className="font-mono">Blocks {firstBlock}–{firstBlock + rows - 1} / {blocks}</span>
          <button type="button" aria-label="Next eight blocks" disabled={firstBlock + rows >= blocks}
            className="rounded border border-[var(--border)] px-2 disabled:opacity-40"
            onClick={() => jump(firstBlock + rows)}>→</button>
        </div>
      </div>
      <svg viewBox={`0 0 ${viewWidth} ${rows * rowHeight + 2}`} className="w-full font-mono"
        role="group" aria-label="512-byte archive blocks">
        {Array.from({ length: rows }, (_, row) => {
          const start = pageStart + row * BLOCK;
          const y = row * rowHeight + 1;
          return (
            <g key={start}>
              <text x={0} y={y + 14} fontSize={11} fill="var(--muted)">{hexOffset(start)}</text>
              <rect x={gutter} y={y} width={BLOCK} height={20} fill={surface} />
              {visible.filter(r => r.start < start + BLOCK && r.end >= start).map(r => {
                const lo = Math.max(start, r.start);
                const hi = Math.min(start + BLOCK - 1, r.end);
                const x = gutter + lo - start;
                const width = hi - lo + 1;
                const hot = offset >= lo && offset <= hi;
                const label = `${r.name} · bytes ${lo}–${hi}`;
                return (
                  <Target key={r.id} label={label} selected={hot} activate={() => select(r, lo)}>
                    <rect x={x} y={y} width={width} height={20}
                      fill={`color-mix(in oklab, ${regionColorVar(r.colorIndex)} 48%, var(--surface))`}
                      stroke={hot ? 'var(--accent)' : 'var(--border)'} />
                    {width > 60 && <text x={x + 5} y={y + 14} fontSize={11} fill="var(--text)">
                      {r.name.slice(0, Math.floor((width - 10) / 7))}
                    </text>}
                  </Target>
                );
              })}
              {offset >= start && offset < start + BLOCK && (
                <line x1={gutter + offset - start} x2={gutter + offset - start}
                  y1={y} y2={y + 20} stroke="var(--text)" strokeWidth={2} pointerEvents="none" />
              )}
              {issues.map(d => {
                const at = d.start;
                if (at === undefined || at < start || at >= start + BLOCK) return null;
                const region = findRegionAtOffset(regions, at);
                if (!region) return null;
                return <Target key={d.code + at} label={`${d.message} · ${hexOffset(at)}`}
                  selected={offset === at} activate={() => select(region, at)}>
                  <path d={`M ${gutter + at - start} ${y + 9} l -5 -8 h 10 Z`}
                    fill="var(--c8)" stroke="var(--text)" />
                </Target>;
              })}
            </g>
          );
        })}
      </svg>
      <p className="break-all text-[var(--muted)]">{hexOffset(offset)} · {selected.summary}</p>
      {issues.filter(d => d.start === offset).map(d => (
        <p key={d.code} className="font-medium">{d.message}</p>
      ))}

      {header && fields && (
        <div className="space-y-2 border-t border-[var(--border)] pt-3">
          <h3 className="break-all font-semibold">Header layout · {header.name}</h3>
          <svg viewBox={`0 0 ${viewWidth} ${8 * rowHeight + 2}`} className="w-full font-mono"
            role="group" aria-label="Header fields in rows of 64 bytes">
            {Array.from({ length: 8 }, (_, row) =>
              <text key={row} x={0} y={row * rowHeight + 15} fill="var(--muted)" fontSize={11}>
                +{hexOffset(row * 64, 3)}
              </text>
            )}
            {fields.map((f, i) => {
              const start = f.offset! - header.start;
              const limit = start + f.length!;
              const color = regionColorVar(i % 8 + 1);
              const hot = field === f;
              const label = `${f.key} · ${f.value} · bytes ${f.offset}–${f.offset! + f.length! - 1}`;
              const segments: ReactNode[] = [];
              for (let at = start; at < limit;) {
                const column = at % 64;
                const span = Math.min(limit - at, 64 - column);
                const x = gutter + column * 8;
                const y = Math.floor(at / 64) * rowHeight + 1;
                segments.push(
                  <g key={at}>
                    <rect x={x} y={y} width={span * 8} height={20}
                      fill={`color-mix(in oklab, ${color} ${hot ? 65 : 32}%, var(--surface))`}
                      stroke={hot ? 'var(--accent)' : 'var(--border)'} />
                    {span * 8 > f.key.length * 7 + 8 && (
                      <text x={x + 4} y={y + 14} fontSize={11} fill="var(--text)">{f.key}</text>
                    )}
                  </g>
                );
                at += span;
              }
              return <Target key={f.key} label={label} selected={hot}
                activate={() => select(header, f.offset!, f.length)}>{segments}</Target>;
            })}
          </svg>
          {field && <p className="break-all font-mono">
            <strong>{field.key}</strong> · {field.value} · {field.length} B at {hexOffset(field.offset!)}
          </p>}
        </div>
      )}
    </section>
  );
}
