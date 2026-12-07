import { useEffect, useId, useMemo, useRef } from 'react';
import type { ByteRegion, FormatDiagnostic, LensProps } from '../../core/types';
import { formatByteSize, hexOffset } from '../../core/rangeIndex';
import type { KerasData, KerasLayer } from './parser';

const PAGE = 48;
const NODE_W = 152;
const NODE_H = 52;
const ROW = 88;
const COLUMN = 172;

function arrange(layers: KerasLayer[]) {
  const byName = new Map(layers.map((layer, i) => [layer.name, i]));
  const parents = layers.map(layer => layer.inputs.flatMap(name => {
    const parent = byName.get(name);
    return parent === undefined ? [] : [parent];
  }));
  const children = layers.map(() => [] as number[]);
  parents.forEach((sources, i) => sources.forEach(source => children[source].push(i)));
  const remaining = parents.map(inputs => inputs.length);
  const queue = remaining.flatMap((n, i) => n === 0 ? [i] : []);
  const depth = layers.map(() => 0);
  for (let n = 0; n < queue.length; n++) {
    const i = queue[n];
    for (const child of children[i]) {
      depth[child] = Math.max(depth[child], depth[i] + 1);
      if (--remaining[child] === 0) queue.push(child);
    }
  }
  const ranks = new Map<number, number[]>();
  depth.forEach((d, i) => {
    const rank = ranks.get(d) ?? [];
    rank.push(i);
    ranks.set(d, rank);
  });
  const width = Math.max(1, ...[...ranks.values()].map(rank => rank.length)) * COLUMN + 8;
  const points = layers.map(() => ({ x: 0, y: 0 }));
  for (const [d, rank] of ranks) {
    rank.forEach((i, j) => {
      points[i] = { x: (width - (rank.length - 1) * COLUMN - NODE_W) / 2 + j * COLUMN, y: 12 + d * ROW };
    });
  }
  return { width, height: 24 + Math.max(0, ...depth) * ROW + NODE_H, points, parents };
}

function selected(region: ByteRegion | undefined, id: string | null, offset: number | undefined) {
  return region && (region.id === id || (offset !== undefined && region.start <= offset && offset <= region.end));
}

function short(value: string, limit: number) {
  return value.length > limit ? value.slice(0, limit - 1) + '…' : value;
}

function layerFindings(layer: KerasLayer, diagnostics: FormatDiagnostic[]) {
  return diagnostics.filter(d => d.start !== undefined && d.start >= layer.start && d.start <= layer.end);
}

export function KerasLens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as KerasData;
  const { members, layers } = data;
  const { regionId, activeBytes } = selection;
  const offset = activeBytes[0];
  const active = layers.find(layer => layer.id === regionId) ??
    layers.find(layer => layer.start <= offset && offset <= layer.end);
  const page = active ? Math.floor(layers.indexOf(active) / PAGE) : 0;
  const visible = useMemo(() => layers.slice(page * PAGE, (page + 1) * PAGE), [layers, page]);
  const graph = useMemo(() => arrange(visible), [visible]);
  const arrow = useId();
  const viewport = useRef<HTMLDivElement>(null);
  const point = active && graph.points[visible.indexOf(active)];
  useEffect(() => {
    const pane = viewport.current;
    if (!pane || !point) return;
    if (point.x < pane.scrollLeft || point.x + NODE_W > pane.scrollLeft + pane.clientWidth) {
      pane.scrollLeft = point.x - (pane.clientWidth - NODE_W) / 2;
    }
    if (point.y < pane.scrollTop || point.y + NODE_H > pane.scrollTop + pane.clientHeight) {
      pane.scrollTop = point.y - (pane.clientHeight - NODE_H) / 2;
    }
  }, [point]);

  function select(target: { id: string; start: number }) {
    onSelect({ regionId: target.id, activeBytes: [target.start] });
  }
  const inspected = members.find(member => [member.local, member.payload, member.directory, member.descriptor]
    .some(region => selected(region, regionId, offset)));
  const findings = active ? layerFindings(active, parsed.diagnostics) : [];
  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <header className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold">{data.modelName ?? 'Model architecture'}</h3>
        <span className="text-[var(--muted)]">{[data.modelClass, data.version && `Keras ${data.version}`].filter(Boolean).join(' · ')}</span>
      </header>

      <div className="flex flex-wrap gap-1.5" aria-label="Archive members">
        {members.map(member => {
          const target = member.payload ?? member.local ?? member.directory;
          if (!target) return null;
          const hot = member === inspected || (active && member.payload?.children?.some(r => r.id === active.id));
          return (
            <button key={(member.directory ?? target).id} type="button" aria-pressed={Boolean(hot)}
              className="min-w-0 max-w-full rounded border px-2 py-1 text-left"
              style={{
                borderColor: hot ? 'var(--accent)' : 'var(--border)',
                background: hot ? 'color-mix(in oklab, var(--accent) 12%, var(--surface))' : 'var(--surface)',
              }}
              onClick={() => select(target)}>
              <span className="block truncate font-mono">{member.name}</span>
              <span className="text-[var(--muted)]">{formatByteSize(member.packed)} · {member.method}</span>
            </button>
          );
        })}
      </div>

      {layers.length > 0 ? (
        <section className="overflow-hidden rounded border border-[var(--border)]">
          <div className="flex items-center justify-between gap-2 bg-[var(--surface-2)] px-3 py-2">
            <h4 className="font-semibold">Layer graph</h4>
            {layers.length > PAGE ? (
              <div className="flex items-center gap-2">
                <button disabled={page === 0} onClick={() => select(layers[(page - 1) * PAGE])}>Previous</button>
                <span>{page * PAGE + 1}–{page * PAGE + visible.length} of {layers.length}</span>
                <button disabled={(page + 1) * PAGE >= layers.length}
                  onClick={() => select(layers[(page + 1) * PAGE])}>Next</button>
              </div>
            ) : <span className="text-[var(--muted)]">{layers.length} layers</span>}
          </div>
          <div ref={viewport} className="max-h-96 overflow-auto bg-[var(--surface)]">
            <svg role="group" aria-label="Model architecture diagram" width={graph.width} height={graph.height}
              style={{ display: 'block', margin: '0 auto' }}>
              <defs>
                <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto">
                  <path d="M0 0 L8 4 L0 8 Z" fill="context-stroke" />
                </marker>
              </defs>
              {graph.parents.flatMap((parents, i) => parents.map(parent => {
                const from = graph.points[parent];
                const to = graph.points[i];
                const x1 = from.x + NODE_W / 2;
                const x2 = to.x + NODE_W / 2;
                const y1 = from.y + NODE_H;
                const bend = (y1 + to.y) / 2;
                const hot = active === visible[i] || active === visible[parent];
                return <path key={`${i}-${parent}`} fill="none" stroke={hot ? 'var(--accent)' : 'var(--muted)'}
                  strokeWidth={hot ? 2.5 : 1.5} markerEnd={`url(#${arrow})`}
                  d={`M ${x1} ${y1} C ${x1} ${bend}, ${x2} ${bend}, ${x2} ${to.y - 1}`} />;
              }))}
              {visible.map((layer, i) => {
                const { x, y } = graph.points[i];
                const hot = layer === active;
                const issues = layerFindings(layer, parsed.diagnostics);
                const color = issues.length ? 'var(--c8)' : layer.inputs.length === 0 ? 'var(--c2)' : 'var(--c4)';
                return (
                  <g key={layer.id} transform={`translate(${x} ${y})`} role="button" tabIndex={0}
                    className="cursor-pointer" aria-label={`${layer.name}, ${layer.className}`} aria-pressed={hot}
                    onClick={() => select(layer)} onKeyDown={event => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        select(layer);
                      }
                    }}>
                    <title>{`${layer.name} · ${layer.className} · ${hexOffset(layer.start)}`}</title>
                    <rect width={NODE_W} height={NODE_H} rx={7} stroke={hot ? 'var(--accent)' : color}
                      strokeWidth={hot ? 3 : 1} fill={`color-mix(in oklab, ${color} ${hot ? 20 : 8}%, var(--surface))`} />
                    <rect x="9" y="12" width="3" height="28" rx="1.5" fill={color} />
                    <text x="21" y="21" fill="var(--text)" fontSize="12" fontWeight="600">{short(layer.name, 18)}</text>
                    <text x="21" y="39" fill="var(--muted)" fontSize="11">{short(layer.className, 17)}</text>
                    {issues.length > 0 && <text x="137" y="38" fill={color} fontWeight="bold">!</text>}
                  </g>
                );
              })}
            </svg>
          </div>
        </section>
      ) : (
        <p className="rounded border border-[var(--border)] p-3 text-[var(--muted)]">
          {parsed.diagnostics.find(d => d.message.includes('config.json') || d.code === 'no-layer-list')?.message ??
            'No layers available in this archive.'}
        </p>
      )}

      {active ? (
        <div className="space-y-1 break-words">
          <div className="flex justify-between gap-2">
            <strong>{active.name}</strong>
            <span className="font-mono text-[var(--muted)]">{hexOffset(active.start)}–{hexOffset(active.end)}</span>
          </div>
          <p>{active.fields.filter(f => f.key !== 'Name').map(f => `${f.key} ${f.value}`).join(' · ')}</p>
          {active.inputs.length > 0 && <p>Receives from {active.inputs.join(', ')}</p>}
          {findings.map(d => <p key={d.start} className="text-[var(--c8)]">{d.message}</p>)}
        </div>
      ) : inspected && (
        <p className="break-words text-[var(--muted)]">
          {inspected.name} · {formatByteSize(inspected.expanded)} expanded
          {inspected.name === 'metadata.json' && data.saved && ` · Saved ${data.saved}`}
        </p>
      )}
    </div>
  );
}
