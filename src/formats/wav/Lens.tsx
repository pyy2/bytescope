import React from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { WavParsedData, WavWavePoint } from './parser';

const SVG_WIDTH = 1000;
const PLOT_LEFT = 54;
const PLOT_RIGHT = 980;
const PLOT_WIDTH = PLOT_RIGHT - PLOT_LEFT;
const TRACK_HEIGHT = 132;

function spanFor(bytes: number[]): [number, number] | null {
  if (bytes.length === 0) return null;
  let minimum = bytes[0];
  let maximum = bytes[0];
  for (let index = 1; index < bytes.length; index++) {
    minimum = Math.min(minimum, bytes[index]);
    maximum = Math.max(maximum, bytes[index]);
  }
  return [minimum, maximum];
}

function overlaps(point: WavWavePoint, span: [number, number] | null): boolean {
  return span !== null && point.start <= span[1] && point.end >= span[0];
}

export const WavLens: React.FC<LensProps> = ({ bytes, parsed, selection, onSelect }) => {
  const data = parsed.data as WavParsedData | undefined;
  const chunks = data?.chunks ?? [];
  const format = data?.format;
  const points = data?.wavePoints ?? [];
  const byteSpan = spanFor(selection.activeBytes);
  const dataChunkIndex = chunks.findIndex((chunk) => chunk.id === 'data');
  const dataRegionId = dataChunkIndex >= 0 ? `wav-chunk-${dataChunkIndex}` : null;
  const visibleChannels = Math.min(format?.channels ?? 0, 8, points[0]?.channels.length ?? 0);
  const plotHeight = Math.max(160, visibleChannels * TRACK_HEIGHT + 30);

  const selectByteRange = (start: number, end: number, regionId: string | null) => {
    onSelect({ regionId, activeBytes: start === end ? [start] : [start, end] });
  };

  return (
    <div className="space-y-4 text-xs" style={{ color: 'var(--text)' }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-semibold text-sm">WAV / RIFF audio lens</div>
          <div className="mt-1 text-[var(--muted)]">
            Chunk map, decoded stream format, and byte-addressable PCM waveform.
          </div>
        </div>
        <div className="rounded-md border px-3 py-2 font-mono" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
          <span className="text-[var(--muted)]">FILE </span>
          <span>{bytes.length.toLocaleString()} B</span>
        </div>
      </div>

      <section className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
        <div className="flex items-center justify-between gap-2">
          <div className="font-semibold">RIFF chunk map</div>
          <div className="font-mono text-[var(--muted)]">declared end {hexOffset(data?.riffEnd ?? 0, 4)}</div>
        </div>
        <svg viewBox={`0 0 ${SVG_WIDTH} 66`} className="w-full h-16" role="img" aria-label="WAV RIFF chunk byte map">
          <rect x="0" y="15" width="1000" height="22" rx="5" fill="var(--surface-2)" stroke="var(--border)" />
          <rect x="0" y="15" width={`${Math.min(1000, (12 / Math.max(1, bytes.length)) * 1000)}`} height="22" rx="5" fill="var(--c1)" opacity="0.72" />
          {chunks.map((chunk, index) => {
            const region = parsed.regions.find((item) => item.id === `wav-chunk-${index}`);
            const color = regionColorVar(region?.colorIndex ?? 7);
            const x = (chunk.start / Math.max(1, bytes.length)) * 1000;
            const width = Math.max(2, ((chunk.end - chunk.start + 1) / Math.max(1, bytes.length)) * 1000);
            const hot = selection.regionId === `wav-chunk-${index}`
              || (byteSpan !== null && chunk.start <= byteSpan[1] && chunk.end >= byteSpan[0]);
            return (
              <g
                key={`${chunk.id}-${index}`}
                role="button"
                tabIndex={0}
                aria-label={`Select ${chunk.id} chunk at byte ${chunk.start}`}
                onClick={() => selectByteRange(chunk.start, chunk.end, `wav-chunk-${index}`)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    selectByteRange(chunk.start, chunk.end, `wav-chunk-${index}`);
                  }
                }}
                className="cursor-pointer"
              >
                <rect
                  x={x}
                  y="15"
                  width={width}
                  height="22"
                  rx="3"
                  fill={color}
                  opacity={hot ? 0.95 : 0.62}
                  stroke={hot ? 'var(--accent)' : 'var(--surface)'}
                  strokeWidth={hot ? 3 : 1}
                />
                {width > 38 && (
                  <text x={x + 5} y="30" fill="var(--text)" fontSize="11" fontFamily="monospace">
                    {chunk.id.trim()}
                  </text>
                )}
                <title>{`${chunk.id} · bytes ${chunk.start}–${chunk.end} · ${chunk.dataLength} payload bytes`}</title>
              </g>
            );
          })}
          <text x="0" y="56" fill="var(--muted)" fontSize="10" fontFamily="monospace">0x0000</text>
          <text x="1000" y="56" textAnchor="end" fill="var(--muted)" fontSize="10" fontFamily="monospace">
            {hexOffset(Math.max(0, bytes.length - 1), 4)}
          </text>
        </svg>
        <div className="flex flex-wrap gap-1.5">
          {chunks.map((chunk, index) => {
            const id = `wav-chunk-${index}`;
            const region = parsed.regions.find((item) => item.id === id);
            const color = regionColorVar(region?.colorIndex ?? 7);
            const selected = selection.regionId === id;
            return (
              <button
                key={`${id}-button`}
                type="button"
                onClick={() => selectByteRange(chunk.start, chunk.end, id)}
                className="rounded border px-2 py-1 font-mono cursor-pointer"
                style={{
                  borderColor: color,
                  background: `color-mix(in oklab, ${color} ${selected ? '30%' : '12%'}, var(--surface))`,
                }}
              >
                <span>{chunk.id}</span>
                <span className="ml-1.5 text-[var(--muted)]">{hexOffset(chunk.start, 4)}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="grid grid-cols-2 md:grid-cols-4 gap-2">
        {[
          { label: 'Encoding', value: format ? `${format.formatName} · ${format.bitsPerSample}-bit` : 'Unknown' },
          { label: 'Sample rate', value: format ? `${format.sampleRate.toLocaleString()} Hz` : '—' },
          { label: 'Channels', value: format ? `${format.channels} · ${format.blockAlign} B/frame` : '—' },
          { label: 'Audio frames', value: (data?.frameCount ?? 0).toLocaleString() },
        ].map((metric) => (
          <div key={metric.label} className="rounded-lg border px-3 py-2" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            <div className="text-[var(--muted)]">{metric.label}</div>
            <div className="mt-1 font-mono font-semibold">{metric.value}</div>
          </div>
        ))}
      </section>

      <section className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <div className="font-semibold">PCM waveform</div>
          <div className="font-mono text-[var(--muted)]">
            {data?.decodedEncoding ?? 'No decoded audio'} · click a bin to select its byte range
          </div>
        </div>
        {points.length > 0 && visibleChannels > 0 ? (
          <svg
            viewBox={`0 0 ${SVG_WIDTH} ${plotHeight}`}
            className="w-full rounded-md"
            style={{ minHeight: `${Math.min(plotHeight, 260)}px`, background: 'var(--surface-2)' }}
            role="img"
            aria-label={`${visibleChannels}-channel decoded WAV waveform`}
          >
            {Array.from({ length: visibleChannels }, (_, channelIndex) => {
              const top = 20 + channelIndex * TRACK_HEIGHT;
              const baseline = top + 48;
              const channelColor = regionColorVar((channelIndex % 8) + 1);
              const pointsForChannel = points.map((point, index) => {
                const sample = point.channels[channelIndex];
                const x = PLOT_LEFT + ((index + 0.5) / points.length) * PLOT_WIDTH;
                const selected = overlaps(point, byteSpan);
                return { point, sample, x, selected };
              });
              const meanPath = pointsForChannel
                .map(({ sample, x }, index) => `${index === 0 ? 'M' : 'L'} ${x.toFixed(2)} ${(baseline - sample.mean * 42).toFixed(2)}`)
                .join(' ');

              return (
                <g key={`channel-${channelIndex}`}>
                  <rect x="0" y={top} width="1000" height="118" fill="transparent" />
                  <line x1={PLOT_LEFT} x2={PLOT_RIGHT} y1={baseline} y2={baseline} stroke="var(--border)" strokeDasharray="4 4" />
                  <line x1={PLOT_LEFT} x2={PLOT_RIGHT} y1={top + 6} y2={top + 6} stroke="var(--border)" opacity="0.45" />
                  <line x1={PLOT_LEFT} x2={PLOT_RIGHT} y1={top + 90} y2={top + 90} stroke="var(--border)" opacity="0.45" />
                  <text x="12" y={top + 17} fill="var(--muted)" fontSize="11" fontFamily="monospace">CH {channelIndex + 1}</text>
                  <text x="12" y={top + 34} fill="var(--muted)" fontSize="9" fontFamily="monospace">+1</text>
                  <text x="12" y={baseline + 3} fill="var(--muted)" fontSize="9" fontFamily="monospace">0</text>
                  <text x="12" y={top + 92} fill="var(--muted)" fontSize="9" fontFamily="monospace">−1</text>
                  {pointsForChannel.map(({ point, sample, x, selected }, index) => {
                    const binWidth = Math.max(1, PLOT_WIDTH / points.length);
                    const y1 = baseline - sample.max * 42;
                    const y2 = baseline - sample.min * 42;
                    return (
                      <g
                        key={`bin-${channelIndex}-${index}`}
                        role="button"
                        tabIndex={0}
                        aria-label={`Channel ${channelIndex + 1}, frames ${point.frameStart} to ${point.frameEnd}, bytes ${point.start} to ${point.end}`}
                        onClick={() => selectByteRange(point.start, point.end, dataRegionId)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            selectByteRange(point.start, point.end, dataRegionId);
                          }
                        }}
                        onMouseEnter={() => onSelect({ hoverByte: point.start })}
                        onMouseLeave={() => onSelect({ hoverByte: null })}
                        className="cursor-pointer"
                      >
                        <rect
                          x={x - binWidth / 2}
                          y={top + 4}
                          width={Math.max(3, binWidth)}
                          height="94"
                          fill={selected ? 'color-mix(in oklab, var(--accent) 13%, transparent)' : 'transparent'}
                        />
                        <line
                          x1={x}
                          x2={x}
                          y1={y1}
                          y2={y2}
                          stroke={selected ? 'var(--accent)' : channelColor}
                          strokeWidth={selected ? 3 : Math.max(1.5, Math.min(5, binWidth * 0.62))}
                          strokeLinecap="round"
                          opacity={selected ? 1 : 0.82}
                        />
                        <title>{`CH ${channelIndex + 1}: frames ${point.frameStart}–${point.frameEnd}; bytes ${point.start}–${point.end}; peak ${sample.min.toFixed(3)} to ${sample.max.toFixed(3)}`}</title>
                      </g>
                    );
                  })}
                  <path d={meanPath} fill="none" stroke={channelColor} strokeWidth="1.4" opacity="0.7" pointerEvents="none" />
                </g>
              );
            })}
            <text x={PLOT_LEFT} y={plotHeight - 5} fill="var(--muted)" fontSize="10" fontFamily="monospace">
              frame 0
            </text>
            <text x={PLOT_RIGHT} y={plotHeight - 5} textAnchor="end" fill="var(--muted)" fontSize="10" fontFamily="monospace">
              frame {Math.max(0, (data?.frameCount ?? 0) - 1).toLocaleString()}
            </text>
          </svg>
        ) : (
          <div className="rounded-md border border-dashed p-6 text-center text-[var(--muted)]" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            {format ? 'No supported PCM or IEEE float samples are available to draw.' : 'A complete fmt chunk is needed before audio samples can be decoded.'}
          </div>
        )}
        {format && format.channels > 8 && (
          <div className="text-[var(--muted)]">Showing the first 8 of {format.channels} channels in the lens.</div>
        )}
      </section>

      {data?.listEntries.length ? (
        <section className="rounded-lg border p-3 space-y-2" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <div className="font-semibold">LIST / INFO metadata</div>
          <div className="grid gap-1.5 sm:grid-cols-2">
            {data.listEntries.map((entry, index) => (
              <button
                key={`${entry.chunkId}-${entry.start}-${index}`}
                type="button"
                onClick={() => selectByteRange(entry.start, entry.end, chunks.findIndex((chunk) => entry.start >= chunk.dataStart && entry.start <= chunk.end) >= 0
                  ? `wav-chunk-${chunks.findIndex((chunk) => entry.start >= chunk.dataStart && entry.start <= chunk.end)}`
                  : null)}
                className="flex items-center justify-between gap-3 rounded border px-2.5 py-2 text-left"
                style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}
              >
                <span className="font-mono font-semibold">{entry.chunkId}</span>
                <span className="truncate">{entry.value || '(empty)'}</span>
                <span className="shrink-0 font-mono text-[var(--muted)]">{hexOffset(entry.start, 4)}</span>
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {parsed.diagnostics.length > 0 && (
        <section className="rounded-lg border p-3" style={{ borderColor: 'var(--border)', background: 'color-mix(in oklab, var(--c4) 8%, var(--surface))' }}>
          <div className="font-semibold">Forensic notes</div>
          <ul className="mt-2 space-y-1.5">
            {parsed.diagnostics.map((diagnostic, index) => (
              <li key={`${diagnostic.code}-${index}`} className="flex flex-wrap gap-x-2">
                <span className="font-mono" style={{ color: diagnostic.severity === 'error' ? 'var(--c4)' : 'var(--accent)' }}>
                  {diagnostic.code}
                </span>
                <span>{diagnostic.message}</span>
                {diagnostic.start !== undefined && (
                  <button
                    type="button"
                    onClick={() => selectByteRange(diagnostic.start!, diagnostic.end ?? diagnostic.start!, null)}
                    className="font-mono text-[var(--muted)] underline underline-offset-2"
                  >
                    {hexOffset(diagnostic.start, 4)}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
};
