import { useMemo } from 'react';
import { findRegionAtOffset, formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { GgufData, Tensor } from './parser';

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

const blockFields: Record<string, [string, number][]> = {
  Q4_K: [['Scale', 2], ['Minimum scale', 2], ['Sub-block scales', 12], ['4-bit weights', 128]],
  Q8_0: [['Scale', 2], ['8-bit weights', 32]],
  F16: [['Half-precision value', 2]],
};

function BlockView({ tensor, storage, byte, jump }: {
  tensor: Tensor;
  storage: ByteRegion;
  byte?: number;
  jump: (offset: number) => void;
}) {
  const fields = blockFields[tensor.type];
  if (!fields || tensor.size === undefined) return null;
  const width = fields.reduce((sum, [, length]) => sum + length, 0);
  const inStorage = byte !== undefined && byte >= storage.start && byte <= storage.end;
  const index = inStorage ? Math.floor((byte - storage.start) / width) : 0;
  const start = storage.start + index * width;
  let cursor = start;
  return (
    <div className="mt-3 border-t border-[var(--border)] pt-2">
      <div className="mb-2 flex flex-wrap justify-between gap-1">
        <strong>{tensor.type} block {index + 1}</strong>
        <span className={muted}>{width} B per block · {hexOffset(start)}</span>
      </div>
      <div className="flex flex-wrap gap-1">
        {fields.map(([label, length], i) => {
          const offset = cursor;
          cursor += length;
          const hot = inStorage && byte >= offset && byte < cursor;
          return (
            <button
              type="button" key={label} disabled={offset > storage.end} aria-pressed={hot}
              onClick={() => jump(offset)}
              className="min-w-fit rounded border p-2 text-left disabled:opacity-40"
              style={{
                flexGrow: length,
                borderColor: hot ? 'var(--accent)' : 'var(--border)',
                background: `color-mix(in oklab, ${regionColorVar(4 + i)} 14%, var(--surface))`,
              }}
            >
              {label}<span className={`ml-1 font-mono ${muted}`}>{length} B</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

export function GgufLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as GgufData;
  const regions = parsed.regions;
  const byId = useMemo(() => new Map(regions.map(r => [r.id, r])), [regions]);
  const byte = selection.activeBytes[0] ?? selection.hoverByte ?? undefined;
  const selected = byId.get(selection.regionId ?? '') ??
    (byte === undefined ? undefined : findRegionAtOffset(regions, byte));
  const tensorIndex = data.tensors.findIndex(t => t.id === selected?.id || (t.payloadId && t.payloadId === selected?.id));
  const tensor = data.tensors[tensorIndex];
  const storage = byId.get(tensor?.payloadId ?? '');
  const metadataPage = Math.floor(Math.max(0, data.metadata.findIndex(m => m.id === selected?.id)) / PAGE_SIZE) * PAGE_SIZE;
  const tensorPage = Math.floor(Math.max(0, tensorIndex) / PAGE_SIZE) * PAGE_SIZE;
  const metadata = data.metadata;
  const architecture = metadata.find(m => m.key === 'general.architecture');
  const highlights = [
    ['Architecture', architecture],
    ['Context length', metadata.find(m => m.key === `${architecture?.value}.context_length`)],
    ['Tokenizer', metadata.find(m => m.key === 'tokenizer.ggml.model')],
  ] as const;

  function select(id: string, offset?: number) {
    const region = byId.get(id);
    if (region) onSelect({ regionId: id, activeBytes: [offset ?? region.start] });
  }

  // Rasterize the whole-file map into at most one column per viewBox unit.
  // Hit testing still resolves the exact offset against the full directory.
  const segments = useMemo(() => {
    const result: { start: number; color: number; width: number }[] = [];
    for (const r of regions) {
      const start = Math.round(800 * r.start / bytes.length);
      const stop = Math.round(800 * (r.end + 1) / bytes.length);
      if (stop <= start) continue;
      const last = result.at(-1);
      if (last && last.color === r.colorIndex && last.start + last.width === start) {
        last.width = stop - last.start;
      } else {
        result.push({ start, width: stop - start, color: r.colorIndex });
      }
    }
    return result;
  }, [regions, bytes.length]);

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <section className={panel}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 className="font-semibold">Weight storage map</h3>
          <span className={`font-mono ${muted}`}>
            {data.version !== undefined && `v${data.version} · ${data.littleEndian ? 'LE' : 'BE'} · `}
            {formatByteSize(bytes.length)}
          </span>
        </div>
        {regions.length > 0 && (
          <svg
            viewBox="0 0 800 36" preserveAspectRatio="none" className="mt-3 h-9 w-full cursor-crosshair"
            role="slider" tabIndex={0} aria-label="File byte offset" aria-valuemin={0}
            aria-valuemax={bytes.length - 1} aria-valuenow={byte ?? selected?.start ?? 0}
            aria-valuetext={selected ? `${selected.name} at ${hexOffset(byte ?? selected.start)}` : undefined}
            onKeyDown={event => {
              const index = selected ? regions.indexOf(selected) : 0;
              const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: regions.length - 1 }[event.key];
              if (next === undefined) return;
              event.preventDefault();
              select(regions[Math.max(0, Math.min(next, regions.length - 1))].id);
            }}
            onClick={event => {
              const bounds = event.currentTarget.getBoundingClientRect();
              if (!bounds.width) return;
              const offset = Math.max(0, Math.min(bytes.length - 1, Math.floor((event.clientX - bounds.left) * bytes.length / bounds.width)));
              const region = findRegionAtOffset(regions, offset);
              if (region) select(region.id, offset);
            }}
          >
            <title>File layout, from header to final byte. Arrow keys select adjacent regions.</title>
            {segments.map((s, i) => (
              <rect key={i} x={s.start} y={5} width={s.width} height={26} fill={regionColorVar(s.color)} />
            ))}
            {selected && (
              <rect x={800 * selected.start / bytes.length} y={2} height={32}
                width={Math.max(1, 800 * (selected.end - selected.start + 1) / bytes.length)}
                fill="none" stroke="var(--text)" strokeWidth={2} />
            )}
          </svg>
        )}
        <div className="flex flex-wrap justify-between gap-1 font-mono">
          <span>{selected ? selected.name : 'File layout'}</span>
          <span className={muted}>{selected && `${hexOffset(selected.start)}–${hexOffset(selected.end)}`}</span>
        </div>
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
          {parsed.bloat.map(slice => (
            <button type="button" key={slice.label} onClick={() => slice.regionId && select(slice.regionId)}>
              <span style={{ color: regionColorVar(slice.colorIndex) }}>■ </span>
              {slice.label} <span className={muted}>{formatByteSize(slice.bytes)}</span>
            </button>
          ))}
        </div>
      </section>

      {metadata.length > 0 && (
        <section className={panel}>
          <h3 className="font-semibold">Model metadata</h3>
          <div className="my-2 flex flex-wrap gap-2">
            {highlights.map(([label, entry]) => entry && (
              <button type="button" key={label} onClick={() => select(entry.id)}
                className="rounded bg-[var(--surface-2)] px-2 py-1 text-left">
                <span className={muted}>{label}</span> <strong>{entry.value}</strong>
              </button>
            ))}
          </div>
          <table className="w-full table-fixed text-left">
            <thead className={muted}><tr><th className="w-5/12">Key</th><th className="w-1/5">Type</th><th>Value</th></tr></thead>
            <tbody>
              {metadata.slice(metadataPage, metadataPage + PAGE_SIZE).map(entry => (
                <tr key={entry.id} className="border-t border-[var(--border)] align-top"
                  style={{ background: selected?.id === entry.id ? 'color-mix(in oklab, var(--c2) 16%, var(--surface))' : undefined }}>
                  <td className="break-all py-1 pr-2"><button type="button" className="text-left" onClick={() => select(entry.id)}>{entry.key}</button></td>
                  <td className="break-all py-1 font-mono">{entry.type}</td><td className="break-words py-1">{entry.value}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <Pager count={metadata.length} start={metadataPage} jump={index => select(metadata[index].id)} />
        </section>
      )}

      {data.tensors.length > 0 && (
        <section className={panel}>
          <div className="mb-2 flex flex-wrap justify-between gap-1">
            <h3 className="font-semibold">Tensor directory</h3>
            <span className={`font-mono ${muted}`}>
              {data.dataStart !== undefined && `Data at ${hexOffset(data.dataStart)} · `}{data.alignment} B alignment
            </span>
          </div>
          {data.tensors.slice(tensorPage, tensorPage + PAGE_SIZE).map(t => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] py-1.5"
              style={{ background: t === tensor ? 'color-mix(in oklab, var(--c3) 15%, var(--surface))' : undefined }}>
              <button type="button" className="min-w-0 break-all text-left" onClick={() => select(t.id)}>
                <strong>{t.name}</strong><br />
                <span className={`font-mono ${muted}`}>{t.type} · {t.dimensions.join(' × ')}</span>
              </button>
              <button type="button" disabled={!t.payloadId} className="rounded bg-[var(--surface-2)] px-2 py-1 font-mono"
                aria-label={`Select ${t.name} storage`} onClick={() => t.payloadId && select(t.payloadId)}>
                +{t.offset.toString()} · {t.size === undefined ? 'unknown size' : `${t.size} B`}
              </button>
            </div>
          ))}
          <Pager count={data.tensors.length} start={tensorPage} jump={index => select(data.tensors[index].id)} />
          {tensor && storage && <BlockView tensor={tensor} storage={storage} byte={byte} jump={offset => select(storage.id, offset)} />}
        </section>
      )}
    </div>
  );
}
