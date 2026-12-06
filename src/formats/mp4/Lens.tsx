import { useMemo } from 'react';
import type { LensProps } from '../../core/types';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { Mp4Atom, Mp4Data } from './parser';

const pageSize = 12;
const width = 480;
const rowHeight = 26;
const mono = 'ui-monospace, monospace';
const tint = (color: string) => `color-mix(in oklab, ${color} 24%, var(--surface))`;

export function Mp4Lens({ bytes, parsed, selection, onSelect }: LensProps) {
  const { atoms, layout } = parsed.data as Mp4Data;
  const roots = useMemo(() => atoms.filter(a => !a.parent), [atoms]);
  const offset = selection.activeBytes[0] ?? selection.hoverByte;
  const selected = atoms.find(a => a.region.id === selection.regionId)
    ?? atoms.reduce<Mp4Atom | undefined>((match, a) =>
      offset != null && a.start <= offset && offset <= a.end ? a : match, undefined)
    ?? atoms[0];
  if (!selected) return <p className="text-xs text-[var(--muted)]">No complete atom header to map.</p>;

  const path: Mp4Atom[] = [];
  for (let a: Mp4Atom | null = selected; a; a = a.parent) path.unshift(a);
  const page = Math.floor(atoms.indexOf(selected) / pageSize);
  const pages = Math.ceil(atoms.length / pageSize);
  const rows = atoms.slice(page * pageSize, (page + 1) * pageSize);
  const select = (a: Mp4Atom, start = a.start, length = 1) => onSelect({
    regionId: a.region.id, activeBytes: Array.from({ length }, (_, i) => start + i), hoverByte: null,
  });
  const action = (a: Mp4Atom, start = a.start, length = 1) => ({
    role: 'button', tabIndex: 0, 'aria-label': `Select ${a.type} at ${hexOffset(start)}`,
    'aria-pressed': selected === a, className: 'cursor-pointer',
    onClick: () => select(a, start, length),
    onKeyDown: (event: React.KeyboardEvent<SVGGElement>) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        select(a, start, length);
      }
    },
  });
  const column = 300;
  const fileX = (byte: number) => width * byte / bytes.length;
  const cursor = offset != null && selected.start <= offset && offset <= selected.end ? offset : selected.start;
  const fields = selected.region.fields ?? [];
  const currentField = fields.find(f => f.offset !== undefined && f.length !== undefined
    && f.offset <= cursor && cursor < f.offset + f.length);

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <strong>File byte timeline</strong>
        <span className="text-[var(--muted)]">Fast-start order · {layout}</span>
      </header>
      <svg viewBox="0 0 480 55" className="block w-full" aria-label="Top-level atoms scaled by file offset">
        <rect y="8" width={width} height="24" fill="var(--surface-2)" />
        {roots.map(a => {
          const w = fileX(a.size);
          const color = regionColorVar(a.region.colorIndex);
          return (
            <g key={a.start} {...action(a)}>
              <title>{a.type} · {hexOffset(a.start)}–{hexOffset(a.end)}</title>
              <rect x={fileX(a.start)} y="8" width={w} height="24" fill={tint(color)}
                stroke={a === path[0] ? 'var(--accent)' : color} strokeWidth={a === path[0] ? 2 : 1} />
              {w > 40 && <text x={fileX(a.start) + w / 2} y="24" textAnchor="middle"
                fontFamily={mono} fill="var(--text)">{a.type}</text>}
            </g>
          );
        })}
        <path d={`M${fileX(cursor)} 2 v34`} stroke="var(--text)" pointerEvents="none" />
        <g fontSize="11" fontFamily={mono} fill="var(--muted)">
          <text y="50">0 B</text>
          <text x={width} y="50" textAnchor="end">{bytes.length.toLocaleString()} B</text>
        </g>
      </svg>

      <div className="flex justify-between items-center gap-2">
        <strong>Atom tree</strong>
        <span className="text-[var(--muted)]">Extent within parent</span>
      </div>
      <svg viewBox={`0 0 ${width} ${rows.length * rowHeight}`} className="block w-full"
        aria-label="Atom hierarchy with byte ranges relative to each parent">
        {rows.map((a, i) => {
          const hot = a === selected;
          const color = regionColorVar(a.region.colorIndex);
          const indent = 10 + Math.min(a.depth, 10) * 10;
          const scale = (width - column - 10) / (a.parent?.size ?? bytes.length);
          return (
            <g key={a.start} transform={`translate(0 ${i * rowHeight})`} {...action(a)}>
              <title>{a.region.summary} · {hexOffset(a.start)}–{hexOffset(a.end)}</title>
              <rect x="1" y="1" width={width - 2} height={rowHeight - 2} rx="4"
                fill={hot ? tint(color) : 'var(--surface)'} stroke={hot ? 'var(--accent)' : 'var(--border)'} />
              {a.parent && <path d={`M${indent - 8} 1 V13 h8`} fill="none" stroke="var(--muted)" />}
              <circle cx={indent + 2} cy="13" r="3" fill={color} />
              <g fontFamily={mono} fontSize="12" fill="var(--text)">
                <text x={indent + 11} y="17">{a.type}</text>
                <text x={column - 14} y="17" textAnchor="end" fill="var(--muted)">{hexOffset(a.start)}</text>
              </g>
              <rect x={column} y="9" width={width - column - 10} height="8" rx="2" fill="var(--surface-2)" />
              <rect x={column + (a.start - (a.parent?.start ?? 0)) * scale} y="9"
                width={Math.max(0.8, a.size * scale)} height="8" rx="2" fill={color} />
            </g>
          );
        })}
      </svg>
      {pages > 1 && <div className="flex justify-between items-center">
        <button type="button" disabled={!page} className="disabled:opacity-40"
          onClick={() => select(atoms[(page - 1) * pageSize])}>← Previous</button>
        <span className="text-[var(--muted)]">{page + 1} / {pages}</span>
        <button type="button" disabled={page + 1 === pages} className="disabled:opacity-40"
          onClick={() => select(atoms[(page + 1) * pageSize])}>Next →</button>
      </div>}
      <nav aria-label="Selected atom ancestry" className="flex flex-wrap gap-1 font-mono items-baseline">
        {path.map((a, i) => <span key={a.start}>
          {i > 0 && <span className="text-[var(--muted)]"> / </span>}
          <button type="button" onClick={() => select(a)} className="underline">{a.type}</button>
        </span>)}
        <span className="ml-auto">{formatByteSize(selected.size)}</span>
      </nav>
      <p className="text-[var(--muted)]">{selected.region.summary}</p>
      <svg viewBox="0 0 480 32" className="block w-full" aria-label="Decoded fields within the selected atom">
        <rect y="8" width={width} height="15" rx="2" fill="var(--surface-2)" />
        {fields.map((f, i) => {
          if (f.offset === undefined || !f.length) return null;
          const scale = width / selected.size;
          const x = (f.offset - selected.start) * scale;
          const active = f === currentField;
          return (
            <g key={f.key} {...action(selected, f.offset, f.length)}
              aria-label={`${f.key}, ${f.value}, at ${hexOffset(f.offset)}`} aria-pressed={active}>
              <title>{f.key} · {f.value} · {f.length} B</title>
              <rect x={x} y={active ? 4 : 8} width={Math.max(0.5, f.length * scale)} height={active ? 23 : 15}
                fill={regionColorVar(1 + i % 8)} stroke="var(--surface)" />
            </g>
          );
        })}
      </svg>
      {currentField && <div className="flex justify-between gap-2 font-mono">
        <span>{currentField.key} · {currentField.value}</span>
        <span className="text-[var(--muted)]">{hexOffset(currentField.offset!)}</span>
      </div>}
    </div>
  );
}
