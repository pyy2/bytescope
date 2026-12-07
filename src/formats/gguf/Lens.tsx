import { useMemo } from 'react';
import { findRegionAtOffset, formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import { decodeBlock, readFloat16, type GgufData, type Tensor } from './parser';

const PAGE_SIZE = 8;
const panel = 'rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3';
const muted = 'text-[var(--muted)]';

function Pager({ count, start, jump }: { count: number; start: number; jump: (index: number) => void }) {
  if (count <= PAGE_SIZE) return null;
  return (
    <div className="mt-2 flex items-center justify-end gap-3 text-xs">
      <button type="button" disabled={start === 0} className="disabled:opacity-40" onClick={() => jump(start - PAGE_SIZE)}>Previous</button>
      <span className={muted}>{start + 1}–{Math.min(start + PAGE_SIZE, count)} of {count}</span>
      <button type="button" disabled={start + PAGE_SIZE >= count} className="disabled:opacity-40" onClick={() => jump(start + PAGE_SIZE)}>Next</button>
    </div>
  );
}

// Exclusive ends of the fields in a quantized block or a window of 32 FP16 values.
const blockParts: Record<string, [label: string, end: number][]> = {
  Q4_K: [['Scale', 2], ['Minimum scale', 4], ['Sub-block scales', 16], ['4-bit weights', 144]],
  Q8_0: [['Scale', 2], ['8-bit weights', 34]],
  F16: [['FP16 values', 64]],
};

function BlockView({ bytes, little, tensor, storage, byte, jump }: {
  bytes: Uint8Array;
  little: boolean;
  tensor: Tensor;
  storage: ByteRegion;
  byte?: number;
  jump: (offset: number) => void;
}) {
  const parts = blockParts[tensor.type];
  const isHalf = tensor.type === 'F16';
  const width = parts.at(-1)![1];
  const focus = byte !== undefined && byte >= storage.start && byte <= storage.end ? byte : storage.start;
  const index = Math.floor((focus - storage.start) / width);
  const start = storage.start + index * width;
  const lanes = Math.min(width, storage.end - start + 1);
  const view = new DataView(bytes.buffer, bytes.byteOffset + start, lanes);
  const heading = isHalf ? `F16 values from ${index * 32}` : `${tensor.type} block ${index + 1}`;
  const weights = decodeBlock(tensor.type, view, little);
  const peak = Math.max(0, ...weights.map(w => Number.isFinite(w.value) ? Math.abs(w.value) : 0));
  const lane = focus - start;
  const groups = parts.map(([label, stop], i) => ({
    label, first: parts[i - 1]?.[1] ?? 0, stop, color: regionColorVar(4 + i),
  }));
  const rows = tensor.type === 'Q4_K' ? 8 : 1;
  const field = groups.find(part => lane < part.stop)!;
  const weightLane = isHalf ? lane - lane % 2 : lane;
  const focused = weights.filter(w => w.lane === weightLane);
  const halfField = !isHalf && field.stop - field.first === 2;
  const fieldValue = halfField && field.stop <= lanes ? `FP16 ${readFloat16(view, field.first, little)}` : hex2(view.getUint8(lane));
  return (
    <section className={panel}>
      <div className="mb-2 flex items-baseline justify-between gap-1">
        <strong>{heading}</strong>
        <div className="flex gap-2">
          <button className="disabled:opacity-40" disabled={!index} onClick={() => jump(start - width)}>Previous</button>
          <button className="disabled:opacity-40" disabled={start + width > storage.end} onClick={() => jump(start + width)}>Next</button>
        </div>
      </div>
      <p className={muted}>{tensor.name} · {weights.length} decoded weights · finite peak |w| {peak}</p>
      <svg role="group" tabIndex={0} aria-label={`${heading} decoded weights, arrow keys select bytes`}
        viewBox={`0 0 292 ${rows * 26}`} className="w-full rounded bg-[var(--surface-2)]"
        onKeyDown={event => {
          const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
          if (step === undefined) return;
          event.preventDefault();
          jump(Math.max(storage.start, Math.min(storage.end, focus + step)));
        }}>
        {Array.from({ length: rows }, (_, row) => (
          <g key={row} transform={`translate(0 ${row * 26 + 13})`}>
            <text x={2} y={3} fontSize={8} fill="var(--muted)">w{row * 32}</text>
            <path d="M30 0 H288" stroke="var(--border)" />
          </g>
        ))}
        {weights.map(w => {
          const x = 30 + (w.index % 32) * 8;
          const zero = Math.floor(w.index / 32) * 26 + 13;
          const finite = Number.isFinite(w.value);
          const height = finite ? Math.max(1, 11 * Math.abs(w.value) / (peak || 1)) : 11;
          const color = finite ? regionColorVar(w.value < 0 ? 5 : 4) : 'var(--c8)';
          const hot = w.lane === weightLane;
          return (
            <g key={w.index} className="cursor-pointer" onClick={() => jump(start + w.lane)}>
              <title>{`w[${w.index}] = ${w.value} · ${hexOffset(start + w.lane)}`}</title>
              <rect x={x} y={zero - 12} width={8} height={24} fill="transparent" />
              <rect x={x} y={w.value < 0 ? zero : zero - height} width={7} height={height}
                fill={hot ? 'var(--accent)' : color} />
            </g>
          );
        })}
      </svg>
      <div className="my-2 flex flex-wrap gap-2">
        {groups.map(({ label, first, stop, color }) => (
          <button key={label} disabled={first >= lanes} aria-pressed={first <= lane && lane < stop}
            onClick={() => jump(start + first)} className="border-b-2 aria-pressed:font-bold disabled:opacity-40" style={{ borderColor: color }}>
            {label} · {Math.min(stop - first, Math.max(0, lanes - first))} B
          </button>
        ))}
      </div>
      <output className="font-mono">{hexOffset(focus)} · {field.label} · {fieldValue}
        {focused.map(w => ` · w[${w.index}] = ${w.value}`)}
      </output>
    </section>
  );
}

export function GgufLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as GgufData;
  const regions = parsed.regions;
  const byId = useMemo(() => new Map(regions.map(r => [r.id, r])), [regions]);
  const byte = selection.activeBytes[0] ?? selection.hoverByte ?? undefined;
  const pinned = byId.get(selection.regionId ?? '');
  const selected = byte === undefined || (pinned && byte >= pinned.start && byte <= pinned.end)
    ? pinned : findRegionAtOffset(regions, byte);
  const tensorIndex = data.tensors.findIndex(t => t.id === selected?.id || (t.payloadId && t.payloadId === selected?.id));
  const tensor = data.tensors[Math.max(tensorIndex, 0)];
  const storage = byId.get(tensor?.payloadId ?? '');
  const findings = useMemo(() => parsed.diagnostics.filter(d =>
    d.code === 'CHAT_TEMPLATE_SSTI' || d.code === 'CHAT_TEMPLATE_TYPE' ||
    d.code === 'DIMENSION_OVERFLOW' || d.code === 'STORAGE_SIZE_OVERFLOW' ||
    d.code === 'TENSOR_OUT_OF_BOUNDS' || d.code === 'TRUNCATED_TENSOR'), [parsed.diagnostics]);
  const findingIndex = findings.findIndex(d => byte !== undefined && byte >= d.start! && byte <= d.end!);
  const findingPage = Math.floor(Math.max(0, findingIndex) / PAGE_SIZE) * PAGE_SIZE;

  function selectByte(offset: number) {
    const region = findRegionAtOffset(regions, offset);
    if (region) select(region.id, offset);
  }

  function select(id: string, offset?: number) {
    const region = byId.get(id);
    if (region) onSelect({ regionId: id, activeBytes: [offset ?? region.start] });
  }

  // Render the address space at a fixed resolution, including overlapping or tiny extents.
  const bands = useMemo(() => {
    const pixels = new Uint8Array(512);
    const column = (offset: number) => Math.round(pixels.length * offset / bytes.length);
    for (const r of regions) pixels.fill(r.colorIndex, column(r.start), column(r.end + 1));
    const stops: string[] = [];
    for (let first = 0, i = 1; i <= pixels.length; i++) {
      if (pixels[i] === pixels[first]) continue;
      stops.push(`${regionColorVar(pixels[first])} ${first / pixels.length * 100}% ${i / pixels.length * 100}%`);
      first = i;
    }
    return stops.join(', ');
  }, [bytes.length, regions]);

  function directory(title: string, entries: GgufData['metadata'] | Tensor[], activeId?: string) {
    if (!entries.length) return null;
    const index = Math.max(0, entries.findIndex(entry => entry.id === activeId));
    const page = index - index % PAGE_SIZE;
    return (
      <section className={panel}>
        <h3 className="mb-1 font-semibold">{title} · {entries.length}</h3>
        <table className="w-full table-fixed text-left">
          <thead className={muted}><tr><th>Name</th><th className="w-1/5">Type</th><th>Value / shape</th></tr></thead>
          <tbody>{entries.slice(page, page + PAGE_SIZE).map(entry => (
            <tr key={entry.id} className="border-t border-[var(--border)] align-top"
              style={{ background: activeId === entry.id ? 'color-mix(in oklab, var(--accent) 14%, var(--surface))' : undefined }}>
              <td className="break-all py-1"><button onClick={() => select(entry.id)}>{'key' in entry ? entry.key : entry.name}</button></td>
              <td className="py-1 font-mono">{entry.type}</td>
              <td className="break-words py-1">{'value' in entry ? entry.value : (
                <button disabled={!entry.payloadId} aria-label={`Select ${entry.name} storage`}
                  onClick={() => entry.payloadId && select(entry.payloadId)} className="break-all text-left font-mono">
                  {entry.dimensions.join(' × ')}<br />+{String(entry.offset)} · {String(entry.size ?? '?')} B
                </button>
              )}</td>
            </tr>
          ))}</tbody>
        </table>
        <Pager count={entries.length} start={page} jump={i => select(entries[i].id)} />
      </section>
    );
  }

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <section className={panel}>
        <h3 className="font-semibold">Weight storage map · {formatByteSize(bytes.length)}</h3>
        <p className={muted}>
          {data.version !== undefined && `GGUF v${data.version} · ${data.littleEndian ? 'LE' : 'BE'} · `}
          {data.alignment} B alignment {data.dataStart !== undefined && `· data at ${hexOffset(data.dataStart)}`}
        </p>
        {regions.length > 0 && (
          <input type="range" aria-label="File byte offset" min={0} max={bytes.length - 1}
            value={byte ?? selected?.start ?? 0} aria-valuetext={selected?.name}
            className="my-2 h-5 w-full cursor-crosshair appearance-none rounded accent-[var(--accent)]"
            style={{ background: `linear-gradient(to right, ${bands})` }}
            onChange={event => selectByte(event.currentTarget.valueAsNumber)}
            onKeyDown={event => {
              const index = selected ? regions.indexOf(selected) : 0;
              const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: regions.length - 1 }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              select(regions[Math.max(0, Math.min(next, regions.length - 1))].id);
            }} />
        )}
        {selected && <p className="font-mono">{selected.name} · {hexOffset(selected.start)}–{hexOffset(selected.end)}</p>}
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          {parsed.bloat.map(slice => (
            <button key={slice.label} onClick={() => slice.regionId && select(slice.regionId)}>
              <span style={{ color: regionColorVar(slice.colorIndex) }}>■ </span>{slice.label} · {formatByteSize(slice.bytes)}
            </button>
          ))}
        </div>
      </section>
      {findings.length > 0 && (
        <section className={panel}>
          <h3 className="font-semibold">Security findings · {findings.length}</h3>
          {findings.slice(findingPage, findingPage + PAGE_SIZE).map(d => (
            <button key={`${d.code}-${d.start}`} type="button" onClick={() => selectByte(d.start!)}
              aria-pressed={byte !== undefined && byte >= d.start! && byte <= d.end!}
              className="mt-1 flex w-full items-baseline gap-2 border-l-2 border-[var(--c8)] px-2 py-1 text-left aria-pressed:bg-[var(--surface-2)]">
              <span className="font-mono">{hexOffset(d.start!)}</span>{d.message}
            </button>
          ))}
          <Pager count={findings.length} start={findingPage} jump={index => selectByte(findings[index].start!)} />
        </section>
      )}

      {storage && blockParts[tensor.type] && tensor.size !== undefined && (
        <BlockView bytes={bytes} little={data.littleEndian} tensor={tensor} storage={storage}
          byte={byte} jump={offset => select(storage.id, offset)} />
      )}
      {directory('Model metadata', data.metadata, selected?.id)}
      {directory('Tensor directory', data.tensors, data.tensors[tensorIndex]?.id)}
    </div>
  );
}
