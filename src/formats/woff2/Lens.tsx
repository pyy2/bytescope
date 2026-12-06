import type { CSSProperties } from 'react';
import type { LensProps } from '../../core/types';
import { formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { Woff2Data } from './parser';

const muted = 'text-[var(--muted)]';
const label = 'font-semibold text-[var(--text)]';
const button = 'rounded border px-2 py-1 text-left';
const pageSize = 8;

function tint(color: string, active: boolean): CSSProperties {
  return {
    color: 'var(--text)',
    borderColor: active ? 'var(--accent)' : 'var(--border)',
    background: `color-mix(in oklab, ${color} ${active ? 25 : 7}%, var(--surface-2))`,
  };
}

export function Woff2Lens({ bytes, parsed, selection, onSelect }: LensProps) {
  const { tables, compression } = parsed.data as Woff2Data;
  const header = parsed.regions.find(region => region.id === 'header');
  const selectedIndex = tables.findIndex(table => table.regionId === selection.regionId);
  const index = Math.max(0, selectedIndex);
  const table = tables[index];
  const pageStart = Math.floor(index / pageSize) * pageSize;
  const stream = parsed.regions.find(region => region.id === 'brotli');
  const extraBlocks = parsed.regions.filter(region =>
    region.category !== 'header' && region.id !== 'brotli' && !region.id.startsWith('table-'));
  const activeByte = selection.activeBytes[0];

  function select(regionId: string, start: number, length = 1) {
    onSelect({
      regionId,
      activeBytes: Array.from({ length }, (_, i) => start + i),
    });
  }

  function isFieldActive(regionId: string, start: number, length: number) {
    return selection.regionId === regionId && activeByte >= start && activeByte < start + length;
  }

  function selectTable(i: number) {
    select(tables[i].regionId, tables[i].offset);
  }

  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      {header && (
        <section aria-label="WOFF2 header">
          <div className="mb-2 flex items-baseline justify-between gap-2">
            <h3 className={label}>File header</h3>
            <span className={muted}>{header.end + 1} / 48 B · big-endian</span>
          </div>
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3">
            {header.fields?.map(field => {
              const start = field.offset!;
              const length = field.length!;
              const hot = isFieldActive(header.id, start, length);
              return (
                <button key={field.key} type="button" className={button}
                  aria-pressed={hot} style={tint('var(--c1)', hot)}
                  onClick={() => select(header.id, start, length)}>
                  <span className={muted}>{field.key}</span>
                  <span className="block break-all font-mono">{field.value}</span>
                </button>
              );
            })}
          </div>
        </section>
      )}

      {table && (
        <section aria-label="Table directory" className="space-y-2">
          <div className="flex items-center justify-between gap-2">
            <h3 className={label}>Table directory</h3>
            <div className="flex items-center gap-2">
              <button type="button" className={`${button} disabled:opacity-40`}
                aria-label="Previous directory entries" disabled={pageStart === 0}
                onClick={() => selectTable(pageStart - pageSize)}>‹</button>
              <span className={muted}>
                {pageStart + 1}–{Math.min(tables.length, pageStart + pageSize)} of {tables.length}
              </span>
              <button type="button" className={`${button} disabled:opacity-40`}
                aria-label="Next directory entries" disabled={pageStart + pageSize >= tables.length}
                onClick={() => selectTable(pageStart + pageSize)}>›</button>
            </div>
          </div>
          <div className="flex flex-wrap gap-1">
            {tables.slice(pageStart, pageStart + pageSize).map((entry, i) => (
              <button key={entry.regionId} type="button" aria-pressed={entry.regionId === selection.regionId}
                className={`${button} font-mono`} style={tint('var(--c3)', entry.regionId === selection.regionId)}
                onClick={() => selectTable(pageStart + i)}>{entry.tag}</button>
            ))}
          </div>

          <div className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface)] p-2">
            <div className="flex items-center justify-between">
              <h4 className="font-mono font-semibold">{table.tag} flags</h4>
              <span className={`${muted} font-mono`}>{hexOffset(table.offset)}</span>
            </div>
            <button type="button" aria-label={`Select ${table.tag} flags`}
              aria-pressed={isFieldActive(table.regionId, table.offset, 1)}
              className="w-full rounded border p-1"
              style={tint('var(--c3)', isFieldActive(table.regionId, table.offset, 1))}
              onClick={() => select(table.regionId, table.offset)}>
              <svg viewBox="0 0 320 50" className="block max-h-16 w-full" aria-hidden="true">
                {Array.from({ length: 8 }, (_, i) => (
                  <g key={i}>
                    <rect x={i * 40 + 1} y="1" width="38" height="25" rx="3"
                      fill={`color-mix(in oklab, var(--c${i < 2 ? 4 : 3}) 30%, var(--surface))`} />
                    <text x={i * 40 + 20} y="19" textAnchor="middle" fontSize="15"
                      fontFamily="monospace" fill="var(--text)">{(bytes[table.offset] >> (7 - i)) & 1}</text>
                  </g>
                ))}
                <text x="40" y="42" textAnchor="middle" fill="var(--text)" fontSize="11">
                  version {table.version}
                </text>
                <text x="200" y="42" textAnchor="middle" fill="var(--text)" fontSize="11">
                  {table.tagIndex === 63 ? '63 · explicit tag follows' : `tag index ${table.tagIndex} · ${table.tag}`}
                </text>
              </svg>
            </button>
            {table.tagIndex === 63 && (
              <button type="button" className={button}
                style={tint('var(--c3)', isFieldActive(table.regionId, table.offset + 1, 4))}
                onClick={() => select(table.regionId, table.offset + 1, 4)}>
                Explicit tag · {table.tag}
              </button>
            )}
            <div className="flex flex-wrap gap-2">
              {([
                ['Original length', table.original],
                ['Transformed length', table.transformed],
              ] as const).map(([name, value]) => {
                if (!value) return null;
                const hot = isFieldActive(table.regionId, value.offset, value.length);
                const encoded = Array.from(bytes.subarray(value.offset, value.offset + value.length), hex2).join(' ');
                return (
                  <button type="button" key={name} aria-pressed={hot} className={button}
                    style={tint('var(--c4)', hot)} onClick={() => select(table.regionId, value.offset, value.length)}>
                    <span className={muted}>{name} · UIntBase128</span>
                    <span className="block font-mono">{encoded} → {value.value} B</span>
                  </button>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {compression && (
        <section aria-label="Brotli compression">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
            <h3 className={label}>Brotli compression</h3>
            {compression.input > 0 && (
              <span className="font-mono">
                {(100 * compression.compressed / compression.input).toFixed(1)}% of input
              </span>
            )}
          </div>
          <button type="button" disabled={!stream} className="w-full space-y-2 rounded border p-2 text-left"
            style={tint('var(--c5)', selection.regionId === 'brotli')}
            aria-label="Select the shared Brotli stream" aria-pressed={selection.regionId === 'brotli'}
            onClick={() => stream && select(stream.id, stream.start)}>
            {([['Table bytes after transforms', compression.input, 'var(--c3)'],
              ['Compressed stream (declared)', compression.compressed, 'var(--c5)']] as const).map(([name, value, color]) => (
              <span className="block" key={name}>
                <span className="mb-1 flex justify-between gap-2">
                  <span>{name}</span><span className="font-mono">{formatByteSize(value)}</span>
                </span>
                <svg viewBox="0 0 100 6" preserveAspectRatio="none" className="h-2 w-full rounded" aria-hidden="true">
                  <rect width="100" height="6" fill="var(--border)" />
                  <rect width={100 * value / Math.max(compression.compressed, compression.input, 1)}
                    height="6" fill={color} />
                </svg>
              </span>
            ))}
          </button>
        </section>
      )}

      {extraBlocks.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {extraBlocks.map(block => (
            <button key={block.id} type="button" className={button}
              aria-pressed={selection.regionId === block.id}
              style={tint(regionColorVar(block.colorIndex), selection.regionId === block.id)}
              onClick={() => select(block.id, block.start)}>
              {block.name} · {formatByteSize(block.end - block.start + 1)}
            </button>
          ))}
        </div>
      )}
      {!header && <p className={muted}>{parsed.summary}</p>}
    </div>
  );
}
