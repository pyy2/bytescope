import { useId, useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ModelData, Operator, Subgraph, Tensor } from './parser';

const panel = 'rounded border border-[var(--border)] bg-[var(--surface)]';
const caption = 'text-[var(--muted)]';
const control = 'rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1 text-xs';
type Pick = (id: string, at?: number, length?: number) => void;

function Node({ x, y, width, label, detail, color, hot, action }: {
  x: number; y: number; width: number; label: string; detail: string;
  color: string; hot: boolean; action?: () => void;
}) {
  return (
    <g transform={`translate(${x} ${y})`} role={action ? 'button' : undefined}
      tabIndex={action ? 0 : undefined} aria-label={`${label}, ${detail}`}
      aria-pressed={action ? hot : undefined} onClick={action}
      style={{ cursor: action ? 'pointer' : 'default' }}
      onKeyDown={event => {
        if (action && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          action();
        }
      }}>
      <title>{label} · {detail}</title>
      <rect x="0" y="-21" width={width} height="42" rx="5"
        fill={`color-mix(in oklab, ${color} ${hot ? 28 : 8}%, var(--surface))`}
        stroke={hot ? 'var(--accent)' : color} strokeWidth={hot ? 2.5 : 1} />
      <text x="10" y="-2" fill="var(--text)" fontSize="12" fontWeight="600">
        {label.length > 16 ? label.slice(0, 15) + '…' : label}
      </text>
      <text x="10" y="13" fill="var(--muted)" fontSize="10">{detail}</text>
    </g>
  );
}

function Stage({ op, tensors, selected, pick, arrow }: {
  op: Operator; tensors: Map<number, Tensor>; selected: string; pick: Pick; arrow: string;
}) {
  // Keep the SVG compact for variadic kernels. Full port lists live in the index vectors.
  const rows = Math.min(6, Math.max(1, op.inputs.length, op.outputs.length));
  const height = rows * 50 + 8;
  const mid = height / 2;
  function ports(values: number[], output: boolean) {
    const visible = values.slice(0, 6);
    return visible.map((index, i) => {
      const tensor = tensors.get(index);
      const y = mid + (i - (visible.length - 1) / 2) * 50;
      const path = output
        ? `M 328,${mid} C 347,${mid} 347,${y} 366,${y}`
        : `M 145,${y} C 164,${y} 164,${mid} 183,${mid}`;
      return (
        <g key={i}>
          <path d={path} fill="none" stroke="var(--muted)" markerEnd={`url(#${arrow})`} />
          <Node x={output ? 369 : 5} y={y} width={140}
            label={tensor?.name || (index === -1 ? 'Optional input' : `Tensor ${index}`)}
            detail={tensor ? `T${index} · ${tensor.type}` : index === -1 ? 'omitted' : 'unresolved'}
            color="var(--c5)" hot={!!tensor && belongs(selected, tensor.id)}
            action={tensor ? () => pick(tensor.id) : undefined} />
        </g>
      );
    });
  }
  return (
    <div className="border-b border-[var(--border)] last:border-b-0">
      <svg viewBox={`0 0 514 ${height}`} width="100%" role="group" aria-label={`Operator ${op.index} dataflow`}>
        {ports(op.inputs, false)}
        {ports(op.outputs, true)}
        <Node x={187} y={mid} width={141} label={op.name} detail={`OP ${op.index} · CODE ${op.opcode}`}
          color="var(--c6)" hot={belongs(selected, op.id)} action={() => pick(op.id)} />
      </svg>
      {(['inputs', 'outputs'] as const).map(side => op[side].length > 6 && (
        <button key={side} className={control} onClick={() => pick(op.id + '/' + side)}>
          Inspect {side} vector ({op[side].length})
        </button>
      ))}
    </div>
  );
}

function belongs(id: string, owner: string) {
  return id === owner || id.startsWith(owner + '/');
}

function Pipeline({ graph, selected, pick }: { graph: Subgraph; selected: string; pick: Pick }) {
  const arrow = useId().replace(/:/g, '');
  const tensors = useMemo(() => new Map(graph.tensors.map(t => [t.index, t])), [graph]);
  const tensor = graph.tensors.find(t => belongs(selected, t.id));
  let focus = graph.operators.findIndex(op => belongs(selected, op.id));
  if (focus < 0 && tensor) {
    focus = graph.operators.findIndex(op => op.inputs.includes(tensor.index) || op.outputs.includes(tensor.index));
  }
  const start = Math.floor(Math.max(0, focus) / 4) * 4;
  const shown = graph.operators.slice(start, start + 4);
  return (
    <div className={panel}>
      <div className="flex items-center justify-between gap-2 px-3 pt-2">
        <span className="font-medium">{graph.name || `Subgraph ${graph.index}`}</span>
        <span className={caption}>{graph.tensors.length} tensors · {graph.operators.length} operators</span>
      </div>
      {shown.length > 0 && (
        <div className={`grid grid-cols-3 px-3 pt-3 font-mono ${caption}`}>
          <span>Inputs</span><span className="text-center">Operator</span><span className="text-right">Outputs</span>
        </div>
      )}
      <svg width="0" height="0" aria-hidden="true">
        <defs>
          <marker id={arrow} viewBox="0 0 8 8" refX="7" refY="4"
            markerWidth="5" markerHeight="5" orient="auto">
            <path d="M0 0 L8 4 L0 8 Z" fill="var(--muted)" />
          </marker>
        </defs>
      </svg>
      {shown.map(op => <Stage key={op.id} {...{ op, tensors, selected, pick, arrow }} />)}
      {!shown.length && <p className={`p-3 ${caption}`}>No decoded operators in this subgraph.</p>}
      {graph.operators.length > 4 && (
        <div className="flex items-center justify-between p-2">
          <button className={control} disabled={start === 0} onClick={() => pick(graph.operators[start - 1].id)}>Previous</button>
          <span>{start + 1}–{start + shown.length} of {graph.operators.length}</span>
          <button className={control} disabled={start + 4 >= graph.operators.length}
            onClick={() => pick(graph.operators[start + 4].id)}>Next</button>
        </div>
      )}
    </div>
  );
}

export function TfliteLens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as ModelData;
  const byId = useMemo(() => new Map(parsed.regions.map(r => [r.id, r])), [parsed]);
  const active = selection.activeBytes[0];
  const regionAt = (at: number) => findRegionAtOffset(parsed.regions, at);
  const current = byId.get(selection.regionId ?? '');
  const region = active !== undefined && (!current || active < current.start || active > current.end)
    ? regionAt(active) : current;
  const selected = region?.id ?? '';
  const graph = data.graphs.find(g => belongs(selected, g.id)) ?? data.graphs[0];
  const pick: Pick = (id, at, length = 1) => {
    const start = at ?? byId.get(id)?.start;
    if (start === undefined) return;
    onSelect({ regionId: id || null, activeBytes: Array.from({ length: Math.min(8, length) }, (_, i) => start + i) });
  };
  const owner = region?.id.replace(/\/[^/]+$/, '') ?? '';
  const tableId = byId.has(selected + '/vtable') ? selected : owner;
  const tensor = graph?.tensors.find(t => belongs(selected, t.id));
  const op = graph?.operators.find(o => belongs(selected, o.id));
  const shortcuts = ['header', 'model', 'model/vtable', tableId, tableId + '/vtable'];
  if (tensor) shortcuts.push(`model/Buffer${tensor.buffer}`);
  if (op) shortcuts.push(`model/OperatorCode${op.opcode}`);
  // Follow the active slot from vtable to inline field, or from a reference to its vector.
  const field = region?.fields?.find(f => f.offset !== undefined && active !== undefined
    && active >= f.offset && active < f.offset + (f.length ?? 1));
  let target: ByteRegion | undefined;
  let targetOffset: number | undefined;
  if (selected.endsWith('/vtable') && field?.value.startsWith('+')) {
    const body = byId.get(tableId);
    const offset = Number(field.value.slice(1));
    if (body && body.start + offset <= body.end && offset >= 4) {
      target = body;
      targetOffset = body.start + offset;
    }
  } else if (field) {
    target = byId.get(selected + '/' + field.key);
  }

  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">Operator pipeline</h3>
          {data.graphs.length > 1 && (
            <select aria-label="Subgraph" className={control} value={graph.id} onChange={e => pick(e.target.value)}>
              {data.graphs.map(g => <option key={g.id} value={g.id}>{g.index} · {g.name}</option>)}
            </select>
          )}
        </div>
        {graph ? <Pipeline {...{ graph, selected, pick }} /> : <p className={caption}>No readable subgraph.</p>}
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">FlatBuffer dissector</h3>
        <div className="flex flex-wrap gap-1">
          {Array.from(new Set(shortcuts)).map(id => {
            const r = byId.get(id);
            return r && <button key={id} className={control} aria-pressed={selected === id}
              style={{ borderColor: selected === id ? 'var(--accent)' : undefined }}
              onClick={() => pick(id)}>{r.name}</button>;
          })}
        </div>
        {region && (
          <div className={`${panel} p-3 space-y-1`}>
            <div className="flex flex-wrap justify-between gap-1">
              <strong style={{ color: regionColorVar(region.colorIndex) }}>{region.name}</strong>
              <span className={`font-mono ${caption}`}>{hexOffset(region.start)}–{hexOffset(region.end)}</span>
            </div>
            <p className={caption}>{region.summary}</p>
            {region.fields?.map(f => (
              <button key={f.key} className="flex w-full items-baseline gap-2 rounded px-1 py-1 text-left font-mono"
                style={{ background: f.offset !== undefined && selection.activeBytes.some(b =>
                  b >= f.offset! && b < f.offset! + (f.length ?? 1))
                  ? 'color-mix(in oklab, var(--accent) 16%, var(--surface))' : undefined }}
                disabled={f.offset === undefined} onClick={() => pick(region.id, f.offset, f.length)}>
                <span className={caption}>{f.offset === undefined ? '' : hexOffset(f.offset)}</span>
                <span className="break-all">{f.key}</span>
                <span className="ml-auto break-all text-right">{f.value}</span>
              </button>
            ))}
            {target && (
              <button className={control} onClick={() => pick(target.id, targetOffset)}>
                Follow {field?.key} → {hexOffset(targetOffset ?? target.start)}
              </button>
            )}
          </div>
        )}
      </section>
      <section className="space-y-2">
        <h3 className="font-semibold">Runtime safety scan</h3>
        {parsed.diagnostics.length === 0 && <p className={caption}>No findings in the inspected model fields.</p>}
        {parsed.diagnostics.map((d, i) => (
          <button key={i} className={`${panel} block w-full space-y-1 p-2 text-left`}
            disabled={d.start === undefined} onClick={() => {
              if (d.start !== undefined) pick(regionAt(d.start)?.id ?? '', d.start, (d.end ?? d.start) - d.start + 1);
            }}>
            <span className="flex flex-wrap items-baseline gap-2 font-mono">
              <strong>{d.severity.toUpperCase()}</strong>
              <span className={caption}>{d.code}</span>
              {d.start !== undefined && <span className="ml-auto">{hexOffset(d.start)}</span>}
            </span>
            <span className="block">{d.message}</span>
          </button>
        ))}
      </section>
    </div>
  );
}
