import type { CSSProperties } from 'react';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { LensProps } from '../../core/types';
import { tensorValue, type NpyData } from './parser';

const muted = 'font-mono text-[var(--muted)]';
const button = 'min-w-0 rounded border px-2 py-1.5 text-left';
const navButton = 'rounded border border-[var(--border)] px-2 py-1 disabled:opacity-40';
type Select = (id: string, start: number, end?: number) => void;

function tint(color: string, active: boolean, intensity = 10): CSSProperties {
  return {
    color: 'var(--text)',
    borderColor: active ? 'var(--accent)' : 'var(--border)',
    background: `color-mix(in oklab, ${color} ${active ? 42 : intensity}%, var(--surface))`,
  };
}

function coordinates(index: number, shape: number[], fortran: boolean) {
  const coords = Array<number>(shape.length);
  for (let i = 0; i < shape.length; i++) {
    const axis = fortran ? i : shape.length - i - 1;
    coords[axis] = index % shape[axis];
    index = Math.floor(index / shape[axis]);
  }
  return `[${coords.join(', ')}]`;
}

function TensorGrid({ data, bytes, focus, select }: {
  data: NpyData; bytes: Uint8Array; focus: number | null; select: Select;
}) {
  const layout = data.preview;
  if (!layout && data.expectedBytes !== '0') {
    return <p className={muted}>Tensor preview unavailable for this declared extent.</p>;
  }
  if (!layout?.count || data.dataStart === undefined) {
    return <p className={muted}>{data.expectedBytes === '0' ? 'Tensor occupies 0 bytes.' : 'No complete tensor elements to preview.'}</p>;
  }
  const base = data.dataStart;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const shape = data.shape!.map(Number);
  const fortran = Boolean(data.fortran);
  const fastAxis = fortran ? 0 : shape.length - 1;
  const run = shape[fastAxis] ?? 1;
  const columns = Math.min(run, 8);
  const rowsPerRun = Math.ceil(run / columns);
  const rowOf = (index: number) => Math.floor(index / run) * rowsPerRun + Math.floor(index % run / columns);
  const firstIndex = (row: number) => Math.floor(row / rowsPerRun) * run + row % rowsPerRun * columns;
  const at = focus === null ? -1 : Math.floor((focus - base) / layout.size);
  const selected = at >= 0 && at < layout.count ? at : -1;
  const page = Math.floor(rowOf(Math.max(selected, 0)) / 6);
  const pages = Math.floor(rowOf(layout.count - 1) / 6) + 1;
  const jump = (index: number) => select('payload', base + index * layout.size, base + (index + 1) * layout.size - 1);

  const rows = [];
  const numbers: number[] = [];
  for (let r = page * 6; r < (page + 1) * 6; r++) {
    const first = firstIndex(r);
    if (first >= layout.count) break;
    const width = Math.min(columns, run - first % run, layout.count - first);
    const cells = [];
    for (let i = first; i < first + width; i++) {
      const value = tensorValue(view, base + i * layout.size, layout);
      const numeric = ['i', 'u', 'f'].includes(layout.kind) ? Number(value) : NaN;
      if (Number.isFinite(numeric)) numbers.push(numeric);
      cells.push({ i, value, numeric, coord: coordinates(i, shape, fortran) });
    }
    rows.push(cells);
  }
  const min = Math.min(...numbers);
  const max = Math.max(...numbers);
  return (
    <section className="space-y-2" aria-label="Tensor preview">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="font-semibold">Tensor preview</h3>
        <span className={muted}>{shape.length ? `Axis ${fastAxis} across` : 'Scalar'} · {layout.size} B per element</span>
      </div>
      <div className="overflow-x-auto rounded border border-[var(--border)] bg-[var(--surface-2)] p-1.5">
        {rows.map(cells => (
          <div key={cells[0].i} className="grid gap-1 py-0.5"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(3.6rem, 1fr))` }}>
            {cells.map(({ i, value, numeric, coord }) => {
              const weight = max > min && Number.isFinite(numeric) ? (numeric / 2 - min / 2) / (max / 2 - min / 2) : 0;
              return (
                <button key={i} type="button" aria-pressed={i === selected}
                  title={`${coord} = ${value} · ${hexOffset(base + i * layout.size)}`}
                  aria-label={`Element ${coord} = ${value}`} onClick={() => jump(i)}
                  className={button + ' font-mono'} style={tint('var(--c5)', i === selected, 12 + (weight || 0) * 34)}>
                  <span className="block truncate text-[10px] text-[var(--muted)]">{coord}</span>
                  <span className="block truncate font-semibold">{value}</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-between">
          <button type="button" className={navButton} disabled={!page} onClick={() => jump(firstIndex((page - 1) * 6))}>Previous rows</button>
          <span className={muted}>{page + 1} / {pages}</span>
          <button type="button" className={navButton} disabled={page + 1 >= pages} onClick={() => jump(firstIndex((page + 1) * 6))}>Next rows</button>
        </div>
      )}
      {selected >= 0 && <p className="break-all font-mono">
        {coordinates(selected, shape, fortran)} = {tensorValue(view, base + selected * layout.size, layout)}
        <span className={muted}> · {hexOffset(base + selected * layout.size)}–{hexOffset(base + (selected + 1) * layout.size - 1)}</span>
      </p>}
    </section>
  );
}

function PickleStream({ data, focus, select }: { data: NpyData; focus: number | null; select: Select }) {
  const ops = data.ops;
  const index = focus === null ? -1 : ops.findIndex(op => op.start <= focus && focus <= op.end);
  const pageSize = 12;
  const pageStart = Math.floor(Math.max(0, index) / pageSize) * pageSize;
  const jump = (i: number) => select('pickle', ops[i].start, ops[i].end);
  const nextRisk = ops.findIndex((op, i) => i > index && op.risk);
  return (
    <section className="space-y-2" aria-label="Pickle disassembly">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">Pickle disassembly</h3>
        <button type="button" disabled={nextRisk < 0} className={navButton} onClick={() => jump(nextRisk)}>Next execution-sensitive opcode</button>
      </div>
      <p className="rounded border p-2" style={tint('var(--c7)', false)}>
        Object dtype · Loading with <code>allow_pickle=True</code> can execute Python code.
      </p>
      <div className="divide-y divide-[var(--border)] rounded border border-[var(--border)]">
        {ops.slice(pageStart, pageStart + pageSize).map((op, i) => (
          <button key={op.start} type="button" onClick={() => jump(pageStart + i)}
            aria-pressed={index === pageStart + i} className="block w-full border-l-2 px-2 py-1 text-left"
            style={tint(op.risk ? 'var(--c7)' : 'var(--c2)', index === pageStart + i, op.risk ? 16 : 4)}>
            <span className={muted}>{hexOffset(op.start)}–{hexOffset(op.end)}</span>
            <strong className="ml-2 font-mono">{op.name}</strong>
            {op.argument && <code className="ml-2 break-all">{op.argument}</code>}
            {op.risk && <span className="block text-[var(--muted)]">{op.risk}</span>}
          </button>
        ))}
      </div>
      {ops.length > 0 && <div className="flex items-center justify-between">
        <button type="button" className={navButton} disabled={!pageStart} onClick={() => jump(pageStart - pageSize)}>Previous</button>
        <span className={muted}>{pageStart + 1}–{Math.min(pageStart + pageSize, ops.length)} of {ops.length} instructions</span>
        <button type="button" className={navButton} disabled={pageStart + pageSize >= ops.length} onClick={() => jump(pageStart + pageSize)}>Next</button>
      </div>}
    </section>
  );
}

export function NpyLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const data = parsed.data as NpyData;
  const focus = selection.activeBytes[0] ?? selection.hoverByte;
  const select: Select = (regionId, start, end = start) => {
    // Keep selections lightweight even for multi-megabyte pickle operands.
    const activeBytes = Array.from({ length: Math.min(end - start + 1, 64) }, (_, i) => start + i);
    onSelect({ regionId, activeBytes });
  };
  const fields = parsed.regions.find(r => r.id === 'header')?.fields;
  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <section className="space-y-2" aria-label="NPY file layout">
        <h2 className="font-semibold">Array layout{data.version && <span className={'ml-2 ' + muted}>NPY {data.version}</span>}</h2>
        <div className="flex flex-wrap gap-1">
          {parsed.regions.map(r => {
            const hot = focus === null ? r.id === selection.regionId : r.start <= focus && focus <= r.end;
            return (
              <button key={r.id} type="button" aria-pressed={hot} title={r.summary}
                onClick={() => select(r.id, r.start)} className={button + ' grow'} style={tint(regionColorVar(r.colorIndex), hot)}>
                <span className="block font-medium">{r.name}</span>
                <span className={muted}>{r.end - r.start + 1} B · {hexOffset(r.start)}</span>
              </button>
            );
          })}
        </div>
        {fields && <div className="grid grid-cols-3 gap-1">
          {fields.map(field => {
            const start = field.offset!;
            const end = start + field.length! - 1;
            const hot = focus !== null && start <= focus && focus <= end;
            return <button key={field.key} type="button" aria-pressed={hot} className={button}
              style={tint('var(--c4)', hot)} onClick={() => select('header', start, end)}>
              <span className={'block ' + muted}>{field.key}</span>
              <strong className="break-all font-mono">{field.value}</strong>
            </button>;
          })}
        </div>}
        {data.expectedBytes !== undefined && data.dataStart !== undefined && (
          <p className={'break-all ' + muted}>
            Declared storage {data.expectedBytes} B · {bytes.length - data.dataStart} B after header
          </p>
        )}
      </section>
      {data.object ? <PickleStream data={data} focus={focus} select={select} /> :
        fields ? <TensorGrid data={data} bytes={bytes} focus={focus} select={select} /> :
          <p className={muted}>{parsed.summary}</p>}
    </div>
  );
}
