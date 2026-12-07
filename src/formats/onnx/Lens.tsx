import { useId, useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, flattenRegions, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { GraphItem, OnnxData } from './parser';

const pageSize = 16;
const cardWidth = 134;
const cardHeight = 48;
const columnStep = 176;
const rowStep = 72;
const chip = 'rounded border border-[var(--border)] bg-[var(--surface)] px-2 py-1 hover:border-[var(--accent)]';

interface Connection {
  from: GraphItem;
  to: GraphItem;
  name: string;
}

function connect(items: GraphItem[]) {
  const rank = new Map<GraphItem, number>();
  const producers = new Map<string, GraphItem>();
  const edges: Connection[] = [];
  // ONNX stores operators in execution order. An initializer can also be an
  // overridable input, so keep both sources visible when their names coincide.
  const defaults = new Map<string, GraphItem>();
  for (const item of items) {
    if (item.kind === 'Initializer') defaults.set(item.label, item);
    else if (item.kind === 'Input') producers.set(item.label, item);
  }
  for (const item of [...items.filter(i => i.kind === 'Operator'), ...items.filter(i => i.kind === 'Output')]) {
    let level = 1;
    for (const name of item.inputs) {
      for (const source of [producers.get(name), defaults.get(name)]) {
        if (!source) continue;
        edges.push({ from: source, to: item, name });
        level = Math.max(level, (rank.get(source) ?? 0) + 1);
      }
    }
    rank.set(item, level);
    for (const name of item.outputs) producers.set(name, item);
  }
  const ordered = [...items].sort((a, b) => (rank.get(a) ?? 0) - (rank.get(b) ?? 0));
  return { ordered, edges, rank };
}

export function OnnxLens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as OnnxData;
  const arrow = useId();
  const topology = useMemo(() => connect(data.items), [data]);
  const regions = useMemo(() => flattenRegions(parsed.regions), [parsed.regions]);
  const selected = regions.find(r => r.id === selection.regionId);
  const offset = selection.activeBytes[0] ?? selected?.start;
  const active = topology.ordered.find(item =>
    item.region.id === selection.regionId ||
    (offset !== undefined && offset >= item.region.start && offset <= item.region.end),
  );
  const page = active ? Math.floor(topology.ordered.indexOf(active) / pageSize) : 0;
  const visible = topology.ordered.slice(page * pageSize, (page + 1) * pageSize);
  const groups = new Map<number, GraphItem[]>();
  for (const item of visible) {
    const rank = topology.rank.get(item) ?? 0;
    const group = groups.get(rank);
    if (group) group.push(item);
    else groups.set(rank, [item]);
  }
  const height = Math.max(1, ...Array.from(groups.values(), g => g.length)) * rowStep;
  const width = 24 + cardWidth + Math.max(groups.size - 1, 0) * columnStep;
  const positions = new Map<GraphItem, { x: number; y: number }>();
  Array.from(groups.values()).forEach((group, column) => {
    group.forEach((item, row) => positions.set(item, {
      x: 12 + column * columnStep,
      y: (height - group.length * rowStep + rowStep - cardHeight) / 2 + row * rowStep,
    }));
  });
  const select = (region: ByteRegion, pos = region.start) =>
    onSelect({ regionId: region.id, activeBytes: [pos] });
  const pages = Math.ceil(topology.ordered.length / pageSize);
  const edges = topology.edges.filter(edge => positions.has(edge.from) && positions.has(edge.to));
  const related = active ? topology.edges.filter(edge => edge.from === active || edge.to === active) : [];
  const metadataButton = (region: ByteRegion, label: string) => {
    const pressed = offset !== undefined && offset >= region.start && offset <= region.end;
    return <button key={region.id} className={chip} aria-pressed={pressed}
      style={{ borderColor: pressed ? 'var(--accent)' : undefined }} onClick={() => select(region)}>
      {label}
    </button>;
  };

  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold">{data.graphName || 'Computation graph'}</h3>
        <div className="flex flex-wrap gap-1">
          {parsed.regions.filter(r => r.name === 'ir_version' || r.name === 'producer_name')
            .map(r => metadataButton(r, r.name === 'ir_version' ? `IR ${r.summary}` : r.summary))}
        </div>
      </header>
      {data.opsets.length > 0 && (
        <div className="flex flex-wrap items-center gap-1 font-mono text-[var(--muted)]">
          Opsets {parsed.regions.filter(r => r.name === 'opset_import').map((r, i) => metadataButton(r, data.opsets[i]))}
        </div>
      )}
      {visible.length > 0 ? (
        <div className="overflow-auto rounded border border-[var(--border)] bg-[var(--surface-2)]" style={{ maxHeight: 420 }}>
          <svg aria-label="ONNX computation graph" role="group" viewBox={`0 0 ${width} ${height}`}
            style={{ display: 'block', width: '100%', minWidth: width * 0.79, minHeight: height * 0.79 }}>
            <defs>
              <marker id={arrow} markerWidth="6" markerHeight="6" refX="6" refY="3" orient="auto">
                <path d="M0 0 L6 3 L0 6 Z" fill="var(--muted)" />
              </marker>
            </defs>
            {edges.map((edge, i) => {
              const from = positions.get(edge.from)!;
              const to = positions.get(edge.to)!;
              const x = from.x + cardWidth;
              const y = from.y + cardHeight / 2;
              const endY = to.y + cardHeight / 2;
              const mid = (x + to.x) / 2;
              const hot = edge.from === active || edge.to === active;
              return (
                <path key={i} d={`M${x} ${y} C${mid} ${y}, ${mid} ${endY}, ${to.x} ${endY}`}
                  fill="none" stroke={hot ? 'var(--accent)' : 'var(--muted)'} strokeWidth={hot ? 2.5 : 1.2}
                  markerEnd={`url(#${arrow})`}>
                  <title>{edge.name}</title>
                </path>
              );
            })}
            {visible.map(item => {
              const { x, y } = positions.get(item)!;
              const color = regionColorVar(item.region.colorIndex);
              const hot = item === active;
              return (
                <g key={item.region.id} transform={`translate(${x} ${y})`} role="button" tabIndex={0}
                  aria-label={`${item.kind} ${item.label}`} aria-pressed={hot}
                  onClick={() => select(item.region)} className="cursor-pointer"
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      select(item.region);
                    }
                  }}>
                  <title>{[item.label, item.detail, hexOffset(item.region.start)].filter(Boolean).join(' · ')}</title>
                  <rect width={cardWidth} height={cardHeight} rx={item.kind === 'Operator' ? 5 : 14}
                    fill={`color-mix(in oklab, ${color} ${hot ? 26 : 10}%, var(--surface))`}
                    stroke={hot ? 'var(--accent)' : color} strokeWidth={hot ? 3 : 1.3} />
                  <text x="12" y="17" fontSize="10" fill="var(--muted)">{item.kind}</text>
                  <text x="12" y="35" fontSize="13" fontFamily="monospace" fill="var(--text)">
                    {item.label.length > 13 ? `${item.label.slice(0, 12)}…` : item.label || '(unnamed)'}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>
      ) : <p className="text-[var(--muted)]">No graph inputs, operators, or outputs decoded.</p>}
      {pages > 1 && (
        <nav aria-label="Graph pages" className="flex items-center gap-2">
          <button className={chip} disabled={page === 0} onClick={() => select(topology.ordered[(page - 1) * pageSize].region)}>Previous</button>
          <span>{page + 1} / {pages}</span>
          <button className={chip} disabled={page + 1 === pages} onClick={() => select(topology.ordered[(page + 1) * pageSize].region)}>Next</button>
        </nav>
      )}
      {active && (
        <div className="space-y-1 rounded border border-[var(--border)] p-2">
          <p className="break-all"><strong>{active.label}</strong> {active.detail}</p>
          <p className="font-mono text-[var(--muted)]">{hexOffset(active.region.start)} – {hexOffset(active.region.end)}</p>
          {related.length > 0 && <div className="flex flex-wrap gap-1">
            {related.slice(0, 64).map((edge, i) => {
              const incoming = edge.to === active;
              const neighbor = incoming ? edge.from : edge.to;
              return <button key={i} className={chip} onClick={() => select(neighbor.region)}>
                {incoming ? 'From' : 'To'} {neighbor.label} · {edge.name}
              </button>;
            })}
            {related.length > 64 && <span>{related.length - 64} more connections</span>}
          </div>}
        </div>
      )}
      {parsed.diagnostics.length > 0 && (
        <div className="space-y-1">
          <h4 className="font-semibold">Inspection findings</h4>
          {parsed.diagnostics.map((finding, i) => {
            const start = finding.start;
            const region = start === undefined ? null : findRegionAtOffset(regions, start);
            return <button key={i} disabled={start === undefined} className={`${chip} block w-full text-left`}
              onClick={() => start !== undefined && onSelect({ regionId: region?.id ?? null, activeBytes: [start] })}>
              <span className="font-mono text-[var(--muted)]">{start === undefined ? finding.severity : hexOffset(start)}</span>
              {' · '}{finding.message}
            </button>;
          })}
        </div>
      )}
    </section>
  );
}
