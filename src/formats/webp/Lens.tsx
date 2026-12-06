import React from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { WebpParsedData } from './parser';

const SVG_WIDTH = 1000;
const TILE_WIDTH = 226;
const TILE_HEIGHT = 82;
const COLUMN_GAP = 14;
const ROW_GAP = 12;
const LEFT = 16;
const TOP = 16;
const COLUMNS = 4;

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MB`;
}

export const WebpLens: React.FC<LensProps> = ({ bytes, parsed, selection, onSelect }) => {
  const data = parsed.data as WebpParsedData | undefined;
  const chunks = data?.chunks ?? [];
  const visibleRegions = parsed.regions.filter((region) =>
    region.id === 'webp-header' || region.id.startsWith('chunk-')
  );
  const rows = Math.max(1, Math.ceil(visibleRegions.length / COLUMNS));
  const svgHeight = TOP * 2 + rows * TILE_HEIGHT + Math.max(0, rows - 1) * ROW_GAP;
  const selectedRegion = parsed.regions.find((region) => region.id === selection.regionId)
    ?? parsed.regions.find((region) => selection.activeBytes.some((offset) =>
      offset >= region.start && offset <= region.end
    ));
  const selectedChunk = chunks.find((chunk) => chunk.regionId === selectedRegion?.id);
  const totalBloat = parsed.bloat.reduce((total, item) => total + item.bytes, 0);
  const composition = [
    { label: 'Lossy', bytes: data?.lossyBytes ?? 0, color: 'var(--c5)' },
    { label: 'Lossless', bytes: data?.losslessBytes ?? 0, color: 'var(--c4)' },
    { label: 'Metadata', bytes: data?.metadataBytes ?? 0, color: 'var(--c6)' },
    { label: 'Animation', bytes: data?.animationBytes ?? 0, color: 'var(--c7)' },
    {
      label: 'Container + other',
      bytes: Math.max(0, totalBloat - (data?.lossyBytes ?? 0) - (data?.losslessBytes ?? 0)
        - (data?.metadataBytes ?? 0) - (data?.animationBytes ?? 0)),
      color: 'var(--muted)',
    },
  ].filter((item) => item.bytes > 0);

  function selectRegion(regionId: string, start: number): void {
    onSelect({ regionId, activeBytes: [start] });
  }

  function selectDiagnostic(start?: number, end?: number): void {
    if (start === undefined || bytes.length === 0) return;
    const active = Math.max(0, Math.min(bytes.length - 1, start));
    const region = parsed.regions.find((candidate) =>
      active >= candidate.start && active <= candidate.end
    );
    const last = end === undefined ? active : Math.max(active, Math.min(bytes.length - 1, end));
    onSelect({ regionId: region?.id ?? null, activeBytes: last === active ? [active] : [active, last] });
  }

  return (
    <div className="space-y-4 text-xs">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-semibold text-sm">WebP RIFF container</div>
          <div className="mt-1 text-[var(--muted)]">Chunk order, codec payloads, and container overhead</div>
        </div>
        <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-2.5 py-1.5 font-mono text-[var(--muted)]">
          {bytes.length.toLocaleString()} bytes · {chunks.length} chunks
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="text-[var(--muted)]">Detected codec</div>
          <div className="mt-1 font-semibold capitalize">{data?.codec ?? 'unknown'}</div>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="text-[var(--muted)]">Canvas</div>
          <div className="mt-1 font-semibold">
            {data?.canvasWidth && data.canvasHeight
              ? `${data.canvasWidth} × ${data.canvasHeight}`
              : 'Not decoded'}
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="text-[var(--muted)]">Lossy chunk span</div>
          <div className="mt-1 font-mono font-semibold" style={{ color: 'var(--c5)' }}>
            {formatBytes(data?.lossyBytes ?? 0)}
          </div>
        </div>
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="text-[var(--muted)]">Lossless chunk span</div>
          <div className="mt-1 font-mono font-semibold" style={{ color: 'var(--c4)' }}>
            {formatBytes(data?.losslessBytes ?? 0)}
          </div>
        </div>
      </div>

      <section className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-3 py-2.5">
          <div className="font-semibold">Chunk sequence</div>
          <div className="font-mono text-[var(--muted)]">click a tile to select its byte range</div>
        </div>
        {visibleRegions.length > 0 ? (
          <div className="overflow-x-auto p-2">
            <svg
              viewBox={`0 0 ${SVG_WIDTH} ${svgHeight}`}
              role="img"
              aria-label="Interactive WebP RIFF header and chunk sequence"
              className="block min-w-[720px] w-full"
            >
              {visibleRegions.map((region, index) => {
                const column = index % COLUMNS;
                const row = Math.floor(index / COLUMNS);
                const x = LEFT + column * (TILE_WIDTH + COLUMN_GAP);
                const y = TOP + row * (TILE_HEIGHT + ROW_GAP);
                const color = regionColorVar(region.colorIndex);
                const highlighted = region.id === selection.regionId
                  || selection.activeBytes.some((offset) => offset >= region.start && offset <= region.end);
                const chunk = chunks.find((candidate) => candidate.regionId === region.id);
                const fourcc = chunk?.fourcc.trim() ?? 'RIFF';
                const size = region.end - region.start + 1;
                return (
                  <g
                    key={region.id}
                    role="button"
                    tabIndex={0}
                    aria-pressed={highlighted}
                    aria-label={`${region.name}, ${size} bytes, offset ${region.start}`}
                    onClick={() => selectRegion(region.id, region.start)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        selectRegion(region.id, region.start);
                      }
                    }}
                    style={{ cursor: 'pointer', outline: 'none' }}
                  >
                    <rect
                      x={x}
                      y={y}
                      width={TILE_WIDTH}
                      height={TILE_HEIGHT}
                      rx="10"
                      fill={`color-mix(in oklab, ${color} ${highlighted ? '30%' : '13%'}, var(--surface))`}
                      stroke={highlighted ? 'var(--accent)' : 'var(--border)'}
                      strokeWidth={highlighted ? 2.5 : 1}
                    />
                    <rect x={x + 1} y={y + 1} width="5" height={TILE_HEIGHT - 2} rx="3" fill={color} />
                    <text x={x + 17} y={y + 24} fill="var(--text)" fontSize="14" fontWeight="700">
                      {fourcc}
                    </text>
                    <text x={x + TILE_WIDTH - 13} y={y + 23} fill="var(--muted)" fontSize="10" textAnchor="end">
                      {formatBytes(size)}
                    </text>
                    <text x={x + 17} y={y + 44} fill="var(--muted)" fontSize="10">
                      {region.name.length > 29 ? `${region.name.slice(0, 27)}…` : region.name}
                    </text>
                    <text x={x + 17} y={y + 64} fill="var(--muted)" fontSize="10" fontFamily="monospace">
                      {hexOffset(region.start, 4)}–{hexOffset(region.end, 4)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        ) : (
          <div className="p-5 text-[var(--muted)]">No complete RIFF chunks are available to map.</div>
        )}
      </section>

      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="mb-2 flex items-center justify-between gap-3">
          <div className="font-semibold">Container byte makeup</div>
          <div className="font-mono text-[var(--muted)]">chunk spans include each 8-byte header and pad</div>
        </div>
        <div className="flex h-3 overflow-hidden rounded-full bg-[var(--surface-2)]">
          {composition.map((item) => (
            <div
              key={item.label}
              title={`${item.label}: ${formatBytes(item.bytes)}`}
              style={{
                width: `${totalBloat > 0 ? (item.bytes / totalBloat) * 100 : 0}%`,
                background: item.color,
              }}
            />
          ))}
        </div>
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
          {composition.map((item) => (
            <div key={item.label} className="flex items-center gap-1.5 text-[var(--muted)]">
              <span className="h-2 w-2 rounded-sm" style={{ background: item.color }} />
              <span>{item.label}</span>
              <span className="font-mono text-[var(--text)]">{formatBytes(item.bytes)}</span>
            </div>
          ))}
        </div>
      </section>

      {selectedRegion && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <div className="font-semibold">{selectedRegion.name}</div>
            <div className="font-mono text-[var(--muted)]">
              {hexOffset(selectedRegion.start, 4)}–{hexOffset(selectedRegion.end, 4)}
            </div>
          </div>
          <div className="mt-2 grid gap-1.5 sm:grid-cols-2">
            {selectedRegion.fields?.map((field, index) => (
              <div key={`${field.key}-${index}`} className="flex justify-between gap-3 rounded bg-[var(--surface-2)] px-2 py-1.5">
                <span className="text-[var(--muted)]">{field.key}</span>
                <span className="text-right font-mono">{field.value}</span>
              </div>
            ))}
            {selectedChunk?.details.map((detail, index) => (
              <div key={`${detail}-${index}`} className="rounded bg-[var(--surface-2)] px-2 py-1.5 text-[var(--muted)]">
                {detail}
              </div>
            ))}
          </div>
        </section>
      )}

      {parsed.diagnostics.length > 0 && (
        <section className="space-y-2">
          <div className="font-semibold">Forensic notes · {parsed.diagnostics.length}</div>
          {parsed.diagnostics.map((diagnostic, index) => (
            <button
              key={`${diagnostic.code}-${index}`}
              type="button"
              onClick={() => selectDiagnostic(diagnostic.start, diagnostic.end)}
              className="block w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2.5 text-left hover:bg-[var(--surface-2)]"
            >
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className="rounded px-1.5 py-0.5 font-mono uppercase"
                  style={{
                    color: diagnostic.severity === 'error' ? 'var(--c5)' : 'var(--c7)',
                    background: `color-mix(in oklab, ${diagnostic.severity === 'error' ? 'var(--c5)' : 'var(--c7)'} 16%, transparent)`,
                  }}
                >
                  {diagnostic.severity}
                </span>
                <span className="font-mono text-[var(--muted)]">{diagnostic.code}</span>
                {diagnostic.start !== undefined && (
                  <span className="ml-auto font-mono text-[var(--muted)]">{hexOffset(diagnostic.start, 4)}</span>
                )}
              </div>
              <div className="mt-1 text-[var(--text)]">{diagnostic.message}</div>
            </button>
          ))}
        </section>
      )}
    </div>
  );
};
