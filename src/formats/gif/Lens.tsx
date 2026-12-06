import React from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { GifParsedData } from './parser';

export const GifLens: React.FC<LensProps> = ({ bytes, parsed, selection, onSelect }) => {
  const data = parsed.data as GifParsedData | undefined;
  const frames = data?.frames ?? [];
  const colors = data?.globalColorTable ?? [];
  const screenRegion = parsed.regions.find((region) => region.id === 'gif-logical-screen');
  const paletteRegion = parsed.regions.find((region) => region.id === data?.globalColorTableRegionId);
  const screenWidth = Math.max(1, data?.width ?? 1);
  const screenHeight = Math.max(1, data?.height ?? 1);
  const screenScale = Math.min(360 / screenWidth, 78 / screenHeight);
  const displayWidth = screenWidth * screenScale;
  const displayHeight = screenHeight * screenScale;
  const screenX = 34 + (370 - displayWidth) / 2;
  const screenY = 27 + (92 - displayHeight) / 2;
  const frameCellWidth = 148;
  const timelineWidth = Math.max(220, frames.length * frameCellWidth + 24);
  const selected = (regionId: string) => selection.regionId === regionId;
  const choose = (regionId: string, offset: number) => {
    onSelect({ regionId, activeBytes: [offset], hoverByte: null });
  };

  const backgroundColor = colors.find((color) => color.index === (data?.backgroundColorIndex ?? -1))?.hex;

  return (
    <div className="space-y-4 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold">GIF animation workbench</div>
          <div className="mt-0.5 text-[var(--muted)]">
            {data?.version ?? 'Unknown version'} · {data?.width ?? 0} × {data?.height ?? 0} logical screen
          </div>
        </div>
        <div className="flex gap-2 font-mono text-[var(--muted)]">
          <span>{colors.length} palette colors</span>
          <span>·</span>
          <span>{frames.length} frames</span>
          <span>·</span>
          <span>{bytes.length} B</span>
        </div>
      </div>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Logical screen &amp; frame bounds</h3>
          <span className="font-mono text-[var(--muted)]">
            {screenRegion ? `${hexOffset(screenRegion.start)}–${hexOffset(screenRegion.end)}` : 'descriptor incomplete'}
          </span>
        </div>
        <svg
          viewBox="0 0 440 142"
          role="img"
          aria-label={`GIF logical screen ${data?.width ?? 0} by ${data?.height ?? 0} pixels`}
          className="h-36 w-full rounded-lg border border-[var(--border)] bg-[var(--surface)]"
        >
          <defs>
            <pattern id="gif-checker" width="12" height="12" patternUnits="userSpaceOnUse">
              <rect width="12" height="12" fill="var(--surface-2)" />
              <rect width="6" height="6" fill="color-mix(in oklab, var(--muted) 20%, var(--surface-2))" />
              <rect x="6" y="6" width="6" height="6" fill="color-mix(in oklab, var(--muted) 20%, var(--surface-2))" />
            </pattern>
          </defs>
          <text x="14" y="17" fill="var(--muted)" fontSize="9" fontFamily="ui-monospace, monospace">
            SCREEN {data?.width ?? 0} × {data?.height ?? 0}
          </text>
          {screenRegion && (
            <g
              role="button"
              tabIndex={0}
              aria-label="Select Logical Screen Descriptor bytes"
              onClick={() => choose(screenRegion.id, screenRegion.start)}
              onMouseEnter={() => onSelect({ hoverByte: screenRegion.start })}
              onMouseLeave={() => onSelect({ hoverByte: null })}
              onKeyDown={(event) => {
                if (event.key === 'Enter' || event.key === ' ') choose(screenRegion.id, screenRegion.start);
              }}
              style={{ cursor: 'pointer' }}
            >
              <rect
                x="20"
                y="22"
                width="400"
                height="102"
                rx="5"
                fill={backgroundColor ?? 'url(#gif-checker)'}
                stroke={selected(screenRegion.id) ? 'var(--accent)' : 'var(--border)'}
                strokeWidth={selected(screenRegion.id) ? 3 : 1}
              />
              {frames.map((frame) => {
                const x = screenX + frame.left * screenScale;
                const y = screenY + frame.top * screenScale;
                const width = Math.max(8, frame.width * screenScale);
                const height = Math.max(8, frame.height * screenScale);
                const regionId = `gif-frame-${frame.index}-descriptor`;
                const hot = selected(regionId) || selection.activeBytes.includes(frame.descriptorStart);
                return (
                  <g
                    key={regionId}
                    role="button"
                    tabIndex={0}
                    aria-label={`Select frame ${frame.index + 1}, ${frame.width} by ${frame.height} pixels at ${frame.left}, ${frame.top}`}
                    onClick={(event) => {
                      event.stopPropagation();
                      choose(regionId, frame.descriptorStart);
                    }}
                    onMouseEnter={() => onSelect({ hoverByte: frame.descriptorStart })}
                    onMouseLeave={() => onSelect({ hoverByte: null })}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') choose(regionId, frame.descriptorStart);
                    }}
                    style={{ cursor: 'pointer' }}
                  >
                    <rect
                      x={x}
                      y={y}
                      width={width}
                      height={height}
                      rx="2"
                      fill={`color-mix(in oklab, ${regionColorVar(3)} 55%, var(--surface))`}
                      stroke={hot ? 'var(--accent)' : regionColorVar(3)}
                      strokeWidth={hot ? 3 : 1.5}
                      strokeDasharray={frame.interlaced ? '4 2' : undefined}
                    />
                    <text x={x + width / 2} y={y + height / 2 + 3} textAnchor="middle" fill="var(--text)" fontSize="9">
                      {frame.index + 1}
                    </text>
                  </g>
                );
              })}
              <text x="24" y="137" fill="var(--muted)" fontSize="8" fontFamily="ui-monospace, monospace">
                Background index {data?.backgroundColorIndex ?? '—'} · aspect byte {data?.pixelAspectRatio ?? '—'}
              </text>
            </g>
          )}
          {!screenRegion && (
            <text x="220" y="78" textAnchor="middle" fill="var(--muted)" fontSize="11">
              Logical Screen Descriptor is truncated
            </text>
          )}
        </svg>
      </section>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Global Color Table</h3>
          <span className="font-mono text-[var(--muted)]">
            {paletteRegion ? `${hexOffset(paletteRegion.start)}–${hexOffset(paletteRegion.end)}` : 'not present'}
          </span>
        </div>
        {colors.length > 0 && paletteRegion ? (
          <div className="grid grid-cols-4 gap-1.5 sm:grid-cols-8">
            {colors.map((color) => {
              const hot = selection.activeBytes.some((offset) => offset >= color.start && offset <= color.end);
              return (
                <button
                  key={color.index}
                  type="button"
                  title={`Palette ${color.index}: ${color.hex} · bytes ${hexOffset(color.start)}–${hexOffset(color.end)}`}
                  onClick={() => choose(paletteRegion.id, color.start)}
                  onMouseEnter={() => onSelect({ hoverByte: color.start })}
                  onMouseLeave={() => onSelect({ hoverByte: null })}
                  className="group flex min-w-0 items-center gap-1.5 rounded border px-1.5 py-1 text-left"
                  style={{
                    borderColor: hot ? 'var(--accent)' : 'var(--border)',
                    background: hot ? 'color-mix(in oklab, var(--accent) 12%, var(--surface))' : 'var(--surface-2)',
                  }}
                >
                  <span className="h-5 w-5 shrink-0 rounded-sm border border-[var(--border)]" style={{ backgroundColor: color.hex }} />
                  <span className="min-w-0 font-mono leading-tight">
                    <span className="block">[{color.index}] {color.hex}</span>
                    <span className="block text-[9px] text-[var(--muted)]">{hexOffset(color.start)}</span>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <div className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[var(--muted)]">
            No complete global palette entries are available.
          </div>
        )}
      </section>

      <section className="space-y-1.5">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold">Frame timing &amp; LZW data blocks</h3>
          <span className="text-[var(--muted)]">graphic control delay is in centiseconds</span>
        </div>
        {frames.length > 0 ? (
          <div className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface)] p-2">
            <svg
              width={timelineWidth}
              height="118"
              viewBox={`0 0 ${timelineWidth} 118`}
              role="img"
              aria-label={`GIF frame timing track with ${frames.length} frames`}
            >
              {frames.map((frame) => {
                const x = 12 + frame.index * frameCellWidth;
                const descriptorId = `gif-frame-${frame.index}-descriptor`;
                const lzwId = `gif-frame-${frame.index}-lzw-data`;
                const descriptor = parsed.regions.find((region) => region.id === descriptorId);
                const lzw = parsed.regions.find((region) => region.id === lzwId);
                const priorImageEnd = frame.index === 0 ? 12 : frames[frame.index - 1].imageEnd;
                const control = parsed.regions
                  .filter((region) => region.id.startsWith('gif-gce-') && region.start > priorImageEnd && region.end < frame.descriptorStart)
                  .at(-1);
                const activeDescriptor = selected(descriptorId) || selection.activeBytes.includes(frame.descriptorStart);
                const activeLzw = lzw ? selected(lzw.id) || selection.activeBytes.includes(lzw.start) : false;
                return (
                  <g key={descriptorId}>
                    <text x={x} y="12" fill="var(--muted)" fontSize="9" fontFamily="ui-monospace, monospace">
                      FRAME {String(frame.index + 1).padStart(2, '0')}
                    </text>
                    {control && (
                      <g
                        role="button"
                        tabIndex={0}
                        aria-label={`Select frame ${frame.index + 1} graphic control extension with ${frame.delayCs ?? 'unknown'} centisecond delay`}
                        onClick={() => choose(control.id, control.start)}
                        onMouseEnter={() => onSelect({ hoverByte: control.start })}
                        onMouseLeave={() => onSelect({ hoverByte: null })}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') choose(control.id, control.start);
                        }}
                        style={{ cursor: 'pointer' }}
                      >
                        <rect
                          x={x}
                          y="19"
                          width="132"
                          height="21"
                          rx="4"
                          fill={`color-mix(in oklab, ${regionColorVar(6)} 24%, var(--surface-2))`}
                          stroke={selected(control.id) ? 'var(--accent)' : regionColorVar(6)}
                        />
                        <text x={x + 7} y="33" fill="var(--text)" fontSize="9" fontFamily="ui-monospace, monospace">
                          GCE · {frame.delayCs === null ? '? cs' : `${frame.delayCs} cs / ${(frame.delayCs / 100).toFixed(2)} s`}
                        </text>
                      </g>
                    )}
                    <g
                      role="button"
                      tabIndex={0}
                      aria-label={`Select frame ${frame.index + 1} image descriptor bytes`}
                      onClick={() => descriptor && choose(descriptor.id, descriptor.start)}
                      onMouseEnter={() => onSelect({ hoverByte: frame.descriptorStart })}
                      onMouseLeave={() => onSelect({ hoverByte: null })}
                      onKeyDown={(event) => {
                        if ((event.key === 'Enter' || event.key === ' ') && descriptor) choose(descriptor.id, descriptor.start);
                      }}
                      style={{ cursor: 'pointer' }}
                    >
                      <rect
                        x={x}
                        y="47"
                        width="132"
                        height="25"
                        rx="4"
                        fill={`color-mix(in oklab, ${regionColorVar(3)} 22%, var(--surface-2))`}
                        stroke={activeDescriptor ? 'var(--accent)' : regionColorVar(3)}
                        strokeWidth={activeDescriptor ? 2 : 1}
                      />
                      <text x={x + 7} y="63" fill="var(--text)" fontSize="9" fontFamily="ui-monospace, monospace">
                        DESC · {frame.width} × {frame.height}
                      </text>
                    </g>
                    {lzw && (
                      <g
                        role="button"
                        tabIndex={0}
                        aria-label={`Select frame ${frame.index + 1} LZW data blocks, ${frame.lzwDataBytes} compressed bytes`}
                        onClick={() => choose(lzw.id, lzw.start)}
                        onMouseEnter={() => onSelect({ hoverByte: lzw.start })}
                        onMouseLeave={() => onSelect({ hoverByte: null })}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') choose(lzw.id, lzw.start);
                        }}
                        style={{ cursor: 'pointer' }}
                      >
                        <rect
                          x={x}
                          y="79"
                          width="132"
                          height="25"
                          rx="4"
                          fill={`color-mix(in oklab, ${regionColorVar(5)} 22%, var(--surface-2))`}
                          stroke={activeLzw ? 'var(--accent)' : regionColorVar(5)}
                          strokeWidth={activeLzw ? 2 : 1}
                        />
                        <text x={x + 7} y="95" fill="var(--text)" fontSize="9" fontFamily="ui-monospace, monospace">
                          LZW · {frame.lzwSubBlocks} blocks · {frame.lzwDataBytes} B
                        </text>
                      </g>
                    )}
                    <text x={x} y="115" fill="var(--muted)" fontSize="8" fontFamily="ui-monospace, monospace">
                      {hexOffset(frame.descriptorStart)}–{hexOffset(frame.imageEnd)}
                    </text>
                  </g>
                );
              })}
            </svg>
          </div>
        ) : (
          <div className="rounded border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2 text-[var(--muted)]">
            No complete image frame was decoded.
          </div>
        )}
      </section>

      {parsed.diagnostics.length > 0 && (
        <section className="space-y-1.5">
          <h3 className="font-semibold">Forensic notes</h3>
          <div className="space-y-1">
            {parsed.diagnostics.map((diagnostic, index) => (
              <button
                key={`${diagnostic.code}-${index}`}
                type="button"
                onClick={() => {
                  const offset = diagnostic.start ?? 0;
                  const region = parsed.regions.find((item) => offset >= item.start && offset <= item.end);
                  onSelect({ regionId: region?.id ?? null, activeBytes: [offset], hoverByte: null });
                }}
                className="flex w-full items-start gap-2 rounded border px-2 py-1.5 text-left"
                style={{
                  borderColor: diagnostic.severity === 'error' ? 'color-mix(in oklab, var(--c1) 60%, var(--border))' : 'var(--border)',
                  background: 'var(--surface-2)',
                }}
              >
                <span className="shrink-0 font-mono text-[var(--muted)]">{diagnostic.start === undefined ? '—' : hexOffset(diagnostic.start)}</span>
                <span>
                  <span className="font-semibold">{diagnostic.code}</span>
                  <span className="ml-1 text-[var(--muted)]">{diagnostic.message}</span>
                </span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
