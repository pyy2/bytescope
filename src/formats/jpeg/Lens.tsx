import React from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { JpegData } from './parser';

const TRACKS: Array<{ category: string; y: number; color: string }> = [
  { category: 'header', y: 16, color: 'var(--c1)' },
  { category: 'metadata', y: 43, color: 'var(--c6)' },
  { category: 'index', y: 70, color: 'var(--c2)' },
  { category: 'payload', y: 97, color: 'var(--c5)' },
  { category: 'trailer', y: 124, color: 'var(--c8)' },
];

export const JpegLens: React.FC<LensProps> = ({ bytes, parsed, selection, onSelect }) => {
  const data = parsed.data as JpegData | undefined;
  const markers = data?.markers ?? [];
  const tables = data?.quantizationTables ?? [];
  const frame = data?.width && data.height ? `${data.width} × ${data.height}` : 'Unknown size';
  const trackHeight = 148;
  const svgWidth = 1000;
  const selectedOffset = selection.activeBytes[0];

  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold">JPEG marker anatomy</div>
          <div className="mt-0.5 text-[var(--muted)]">SOI → metadata and tables → frame → entropy scan → EOI</div>
        </div>
        <div className="flex gap-2 font-mono text-[var(--muted)]">
          <span className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1">{frame}</span>
          <span className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1">{markers.length} markers</span>
          <span className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-2 py-1">{data?.scanCount ?? 0} scan(s)</span>
        </div>
      </div>

      {data?.hasGps && (
        <div className="rounded-lg border p-3" style={{
          borderColor: 'color-mix(in oklab, var(--c8) 65%, var(--border))',
          background: 'color-mix(in oklab, var(--c8) 13%, var(--surface))',
        }}>
          <div className="font-semibold" style={{ color: 'var(--c8)' }}>EXIF location privacy warning</div>
          <div className="mt-1 text-[var(--muted)]">This image contains a GPS IFD pointer in its EXIF metadata. The location may identify where the photo was taken.</div>
          <button
            type="button"
            className="mt-2 rounded border px-2 py-1 font-mono"
            style={{ borderColor: 'var(--c8)', background: 'color-mix(in oklab, var(--c8) 18%, var(--surface))' }}
            onClick={() => {
              const exif = markers.find((marker) => marker.name === 'APP1' && marker.detail?.includes('GPS'));
              if (exif) onSelect({ regionId: parsed.regions.find((region) => region.start === exif.start)?.id ?? null, activeBytes: [exif.payloadStart] });
            }}
          >
            Select EXIF GPS segment
          </button>
        </div>
      )}

      <div className="overflow-hidden rounded-lg border border-[var(--border)] bg-[var(--surface)]">
        <div className="flex items-center justify-between border-b border-[var(--border)] px-3 py-2">
          <span className="font-semibold">Byte layout</span>
          <span className="font-mono text-[var(--muted)]">{bytes.length.toLocaleString()} bytes</span>
        </div>
        <div className="overflow-x-auto px-3 py-2">
          <svg viewBox={`0 0 ${svgWidth} ${trackHeight}`} role="img" aria-label="JPEG byte regions grouped by structure" className="min-w-[600px] w-full">
            {TRACKS.map((track) => (
              <g key={track.category}>
                <text x="0" y={track.y + 9} fill="var(--muted)" fontSize="11" fontFamily="monospace">{track.category}</text>
                <line x1="86" x2="1000" y1={track.y + 5} y2={track.y + 5} stroke="var(--border)" strokeWidth="1" />
              </g>
            ))}
            {parsed.regions.map((region) => {
              const track = TRACKS.find((entry) => entry.category === region.category) ?? TRACKS[1];
              const x = 88 + region.start * (912 / Math.max(1, bytes.length));
              const width = Math.max(2, (region.end - region.start + 1) * (912 / Math.max(1, bytes.length)));
              const active = selection.regionId === region.id;
              const color = regionColorVar(region.colorIndex);
              const labelFits = width > 42;
              return (
                <g
                  key={region.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${region.name}, bytes ${region.start} to ${region.end}`}
                  onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') onSelect({ regionId: region.id, activeBytes: [region.start] });
                  }}
                  style={{ cursor: 'pointer' }}
                >
                  <title>{`${region.name} · ${hexOffset(region.start, 4)}–${hexOffset(region.end, 4)}`}</title>
                  <rect
                    x={x}
                    y={track.y - 1}
                    width={Math.min(width, Math.max(0, 1000 - x))}
                    height="13"
                    rx="3"
                    fill={color}
                    fillOpacity={active ? 0.95 : 0.62}
                    stroke={active ? 'var(--accent)' : 'color-mix(in oklab, var(--border) 75%, transparent)'}
                    strokeWidth={active ? 2 : 0.6}
                  />
                  {labelFits && <text x={x + 4} y={track.y + 9} fill="var(--text)" fontSize="9" pointerEvents="none">{region.name}</text>}
                </g>
              );
            })}
          </svg>
        </div>
      </div>

      <div className="grid gap-3 lg:grid-cols-[minmax(0,1.15fr)_minmax(300px,0.85fr)]">
        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-semibold">Marker stream</h3>
            <span className="text-[var(--muted)]">Select a marker to inspect its byte range</span>
          </div>
          <div className="max-h-64 space-y-1 overflow-y-auto pr-1">
            {markers.map((marker, index) => {
              const region = parsed.regions.find((item) => item.start === marker.start && item.name === marker.name);
              const selected = region?.id === selection.regionId;
              const color = region ? regionColorVar(region.colorIndex) : 'var(--accent)';
              return (
                <button
                  key={`${marker.name}-${marker.start}-${index}`}
                  type="button"
                  className="flex w-full items-center gap-2 rounded-md border px-2 py-1.5 text-left"
                  style={{
                    borderColor: selected ? 'var(--accent)' : 'var(--border)',
                    background: selected ? 'color-mix(in oklab, var(--accent) 12%, var(--surface))' : 'var(--surface-2)',
                  }}
                  onClick={() => onSelect({ regionId: region?.id ?? null, activeBytes: [marker.start] })}
                >
                  <span className="min-w-12 font-mono font-semibold" style={{ color }}>{marker.name}</span>
                  <span className="font-mono text-[var(--muted)]">{hexOffset(marker.start, 4)}</span>
                  <span className="min-w-0 flex-1 truncate text-[var(--muted)]">{marker.detail ?? `${marker.end - marker.start + 1} marker bytes`}</span>
                  <span className="font-mono text-[var(--muted)]">{marker.end - marker.start + 1} B</span>
                </button>
              );
            })}
          </div>
        </section>

        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="font-semibold">Baseline frame</h3>
            <span className="font-mono text-[var(--muted)]">{data?.precision ?? 0}-bit · {data?.components.length ?? 0} components</span>
          </div>
          <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] p-3">
            <div className="text-lg font-semibold">{frame}</div>
            <div className="mt-1 text-[var(--muted)]">SOF0 frame dimensions and component sampling</div>
            <div className="mt-3 space-y-1.5">
              {(data?.components ?? []).map((component) => (
                <div key={component.id} className="flex items-center justify-between rounded border border-[var(--border)] px-2 py-1.5">
                  <span className="font-mono">Component {component.id}</span>
                  <span className="text-[var(--muted)]">sampling {component.horizontalSampling}×{component.verticalSampling} · DQT {component.quantizationTable}</span>
                </div>
              ))}
            </div>
          </div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {[
              { label: data?.hasExif ? 'EXIF present' : 'No EXIF', tone: data?.hasExif ? 'var(--c6)' : 'var(--muted)' },
              { label: data?.hasGps ? 'GPS found' : 'No GPS IFD', tone: data?.hasGps ? 'var(--c8)' : 'var(--muted)' },
            ].map((item) => (
              <span key={item.label} className="rounded-full border border-[var(--border)] px-2 py-1" style={{ color: item.tone }}>{item.label}</span>
            ))}
          </div>
        </section>
      </div>

      <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-semibold">DQT quantization matrix</h3>
            <div className="mt-0.5 text-[var(--muted)]">Natural 8 × 8 coefficient order · click a cell to select its source bytes</div>
          </div>
          <span className="font-mono text-[var(--muted)]">{tables.length} table(s)</span>
        </div>
        {tables.length === 0 ? (
          <div className="rounded-md border border-dashed border-[var(--border)] p-4 text-center text-[var(--muted)]">No complete DQT table was decoded.</div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {tables.map((table, tableIndex) => (
              <div key={`${table.id}-${table.start}`} className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] p-3">
                <div className="mb-2 flex items-center justify-between">
                  <span className="font-semibold">Table {table.id}</span>
                  <span className="font-mono text-[var(--muted)]">{table.precision}-bit · {hexOffset(table.start, 4)}</span>
                </div>
                <div className="grid grid-cols-8 gap-1" role="grid" aria-label={`Quantization table ${table.id}`}>
                  {table.values.map((value, cellIndex) => {
                    const offset = table.valueOffsets[cellIndex];
                    const active = selectedOffset === offset || (selection.regionId === `jpeg-marker-${markers.findIndex((marker) => marker.code === 0xdb) + 1}` && selection.activeBytes.includes(offset));
                    const intensity = Math.max(8, Math.min(76, Math.round((value / Math.max(1, ...table.values)) * 70)));
                    const color = tableIndex === 0 ? 'var(--c4)' : 'var(--c7)';
                    return (
                      <button
                        key={`${cellIndex}-${offset}`}
                        type="button"
                        role="gridcell"
                        aria-label={`Row ${Math.floor(cellIndex / 8) + 1}, column ${(cellIndex % 8) + 1}: ${value}`}
                        title={`Coefficient ${value} at ${hexOffset(offset, 4)}`}
                        className="aspect-square min-w-0 rounded border font-mono text-[10px] sm:text-xs"
                        style={{
                          borderColor: active ? 'var(--accent)' : 'color-mix(in oklab, var(--border) 75%, transparent)',
                          background: `color-mix(in oklab, ${color} ${active ? Math.max(intensity, 28) : intensity}%, var(--surface))`,
                          boxShadow: active ? 'inset 0 0 0 1px var(--accent)' : undefined,
                        }}
                        onClick={() => onSelect({ regionId: parsed.regions.find((region) => region.start <= offset && region.end >= offset)?.id ?? null, activeBytes: [offset] })}
                      >
                        {value}
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      {parsed.diagnostics.length > 0 && (
        <section className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3">
          <div className="mb-2 font-semibold">Parser findings</div>
          <div className="space-y-1.5">
            {parsed.diagnostics.map((diagnostic, index) => (
              <button
                key={`${diagnostic.code}-${index}`}
                type="button"
                className="flex w-full items-start gap-2 rounded border border-[var(--border)] p-2 text-left"
                style={{ background: 'var(--surface-2)' }}
                onClick={() => {
                  if (diagnostic.start !== undefined) {
                    const region = parsed.regions.find((item) => diagnostic.start! >= item.start && diagnostic.start! <= item.end);
                    onSelect({ regionId: region?.id ?? null, activeBytes: [diagnostic.start] });
                  }
                }}
              >
                <span className="rounded px-1.5 py-0.5 font-mono" style={{
                  color: diagnostic.severity === 'error' ? 'var(--c8)' : diagnostic.severity === 'warning' ? 'var(--c7)' : 'var(--muted)',
                  background: `color-mix(in oklab, ${diagnostic.severity === 'error' ? 'var(--c8)' : 'var(--c7)'} 15%, var(--surface))`,
                }}>{diagnostic.code}</span>
                <span className="flex-1 text-[var(--muted)]">{diagnostic.message}</span>
                {diagnostic.start !== undefined && <span className="font-mono text-[var(--muted)]">{hexOffset(diagnostic.start, 4)}</span>}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
