import React from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { Id3Frame, Mp3Data, MpegFrame } from './parser';

function formatTime(seconds: number): string {
  return `${seconds.toFixed(3)} s`;
}

function frameRegionId(index: number): string {
  return `mpeg-frame-${index}`;
}

function id3RegionId(index: number): string {
  return `id3-frame-${index}`;
}

export const Mp3Lens: React.FC<LensProps> = ({ parsed, selection, onSelect, bytes }) => {
  const data = parsed.data as Mp3Data | undefined;
  const id3Frames = data?.id3Frames ?? [];
  const mpegFrames = data?.mpegFrames ?? [];
  const totalAudioBytes = mpegFrames.reduce((sum, frame) => sum + frame.size, 0);
  const duration = data?.durationSeconds ?? 0;

  const isRegionSelected = (regionId: string, start: number, end: number): boolean =>
    selection.regionId === regionId || selection.activeBytes.some((byte) => byte >= start && byte <= end);

  const selectRange = (regionId: string, start: number): void => {
    onSelect({ regionId, activeBytes: [start] });
  };

  const renderFrameButton = (frame: Id3Frame, index: number): React.ReactNode => {
    const regionId = id3RegionId(index);
    const selected = isRegionSelected(regionId, frame.start, frame.end);
    const region = parsed.regions.find((entry) => entry.id === regionId);
    const color = regionColorVar(region?.colorIndex ?? (frame.id === 'APIC' ? 5 : 2));
    const detail = frame.text
      ? frame.text
      : frame.id === 'APIC'
        ? `${frame.mimeType ?? 'image'} · ${frame.imageBytes ?? 0} image bytes`
        : `${frame.payloadSize} payload bytes`;

    return (
      <button
        key={`${frame.id}-${frame.start}`}
        type="button"
        onClick={() => selectRange(regionId, frame.start)}
        className="grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-3 rounded-lg border px-3 py-2 text-left transition-colors"
        style={{
          borderColor: selected ? 'var(--accent)' : 'var(--border)',
          background: selected ? `color-mix(in oklab, ${color} 16%, var(--surface))` : 'var(--surface-2)',
        }}
      >
        <span
          className="rounded px-2 py-1 font-mono font-semibold"
          style={{ color, background: `color-mix(in oklab, ${color} 14%, transparent)` }}
        >
          {frame.id}
        </span>
        <span className="min-w-0">
          <span className="block truncate font-medium">{detail}</span>
          <span className="block font-mono text-[var(--muted)]">
            {hexOffset(frame.start, 4)}–{hexOffset(frame.end, 4)} · {frame.end - frame.start + 1} B
          </span>
        </span>
        {frame.id === 'APIC' && (frame.imageBytes ?? 0) > 16 * 1024 && (
          <span className="rounded-full border px-2 py-1 text-[var(--muted)]" style={{ borderColor: 'var(--c5)' }}>
            large art
          </span>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-4 text-xs" style={{ color: 'var(--text)' }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="text-sm font-semibold">MP3 audio structure</div>
          <div className="mt-1 max-w-2xl text-[var(--muted)]">{parsed.summary}</div>
        </div>
        <div className="rounded-lg border px-3 py-2 font-mono text-[var(--muted)]" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
          {bytes.length.toLocaleString()} B file
        </div>
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-lg border p-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <div className="text-[var(--muted)]">ID3 tag</div>
          <div className="mt-1 font-mono font-semibold">{data?.id3Version ? `v${data.id3Version}` : 'not present'}</div>
          <div className="mt-1 truncate text-[var(--muted)]">{data?.title || 'No title'}{data?.artist ? ` · ${data.artist}` : ''}</div>
        </div>
        <div className="rounded-lg border p-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <div className="text-[var(--muted)]">Audio stream</div>
          <div className="mt-1 font-mono font-semibold">{mpegFrames.length} frames · {duration.toFixed(3)} s</div>
          <div className="mt-1 text-[var(--muted)]">{totalAudioBytes.toLocaleString()} frame bytes</div>
        </div>
        <div className="rounded-lg border p-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
          <div className="text-[var(--muted)]">Average bitrate</div>
          <div className="mt-1 font-mono font-semibold">{Math.round(data?.averageBitrateKbps ?? 0)} kbps</div>
          <div className="mt-1 text-[var(--muted)]">MPEG frame header estimate</div>
        </div>
      </div>

      {id3Frames.length > 0 && (
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="font-semibold">ID3v2 frames</h3>
            <span className="font-mono text-[var(--muted)]">TIT2 · TPE1 · APIC</span>
          </div>
          <div className="grid gap-2 lg:grid-cols-2">
            {id3Frames.map(renderFrameButton)}
          </div>
        </section>
      )}

      <section className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-semibold">MPEG frame timeline</h3>
          <span className="font-mono text-[var(--muted)]">
            {mpegFrames[0] ? `${mpegFrames[0].sampleRate.toLocaleString()} Hz` : 'sample rate unavailable'}
            {mpegFrames[0] ? ` · ${mpegFrames[0].version} Layer ${mpegFrames[0].layer}` : ''}
          </span>
        </div>

        {mpegFrames.length > 0 ? (
          <div className="overflow-hidden rounded-lg border p-2 sm:p-3" style={{ borderColor: 'var(--border)', background: 'var(--surface)' }}>
            <svg
              viewBox="0 0 780 104"
              role="img"
              aria-label="Interactive MPEG frame bitrate timeline"
              className="h-auto w-full"
            >
              <text x="24" y="14" fill="var(--muted)" fontSize="10">0.000 s</text>
              <text x="756" y="14" fill="var(--muted)" fontSize="10" textAnchor="end">{formatTime(duration)}</text>
              <line x1="24" y1="24" x2="756" y2="24" stroke="var(--border)" />
              {mpegFrames.map((frame: MpegFrame, index: number) => {
                const regionId = frameRegionId(index);
                const selected = isRegionSelected(regionId, frame.start, frame.end);
                const frameWidth = duration > 0 ? Math.max(3, (frame.durationSeconds / duration) * 732 - 2) : 8;
                const x = 24 + (duration > 0 ? (frame.timelineStartSeconds / duration) * 732 : index * 10);
                const region = parsed.regions.find((entry) => entry.id === regionId);
                const color = regionColorVar(region?.colorIndex ?? 4);
                return (
                  <g
                    key={`${frame.start}-${index}`}
                    role="button"
                    tabIndex={0}
                    aria-label={`Frame ${index + 1}, ${frame.bitrateKbps} kilobits per second, ${frame.sampleRate} hertz`}
                    onClick={() => selectRange(regionId, frame.start)}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault();
                        selectRange(regionId, frame.start);
                      }
                    }}
                    style={{ cursor: 'pointer', outline: 'none' }}
                  >
                    <title>{`Frame ${index + 1}: ${frame.bitrateKbps} kbps · ${frame.sampleRate} Hz · ${hexOffset(frame.start, 4)}`}</title>
                    <rect
                      x={x}
                      y="30"
                      width={frameWidth}
                      height="34"
                      rx="4"
                      fill={`color-mix(in oklab, ${color} ${selected ? '82%' : '58%'}, var(--surface-2))`}
                      stroke={selected ? 'var(--accent)' : color}
                      strokeWidth={selected ? 2 : 1}
                    />
                    {frameWidth > 36 && (
                      <text x={x + frameWidth / 2} y="51" fill="var(--text)" fontSize="10" textAnchor="middle">
                        {frame.bitrateKbps}
                      </text>
                    )}
                  </g>
                );
              })}
              <line x1="24" y1="72" x2="756" y2="72" stroke="var(--border)" />
              <text x="24" y="91" fill="var(--muted)" fontSize="10">Frame bytes: {totalAudioBytes.toLocaleString()}</text>
              <text x="756" y="91" fill="var(--muted)" fontSize="10" textAnchor="end">Click a segment to inspect its header</text>
            </svg>
            <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-[var(--muted)]">
              {mpegFrames.map((frame, index) => {
                const regionId = frameRegionId(index);
                const selected = isRegionSelected(regionId, frame.start, frame.end);
                return (
                  <button
                    key={`legend-${frame.start}`}
                    type="button"
                    onClick={() => selectRange(regionId, frame.start)}
                    className="rounded px-1 font-mono"
                    style={{
                      color: selected ? 'var(--text)' : 'var(--muted)',
                      background: selected ? 'color-mix(in oklab, var(--c4) 18%, transparent)' : 'transparent',
                    }}
                  >
                    #{index + 1} {frame.bitrateKbps} kbps · {hexOffset(frame.start, 4)} · {formatTime(frame.timelineStartSeconds)}
                  </button>
                );
              })}
            </div>
          </div>
        ) : (
          <div className="rounded-lg border p-4 text-[var(--muted)]" style={{ borderColor: 'var(--border)', background: 'var(--surface-2)' }}>
            No complete MPEG audio frame was decoded.
          </div>
        )}
      </section>

      {parsed.diagnostics.length > 0 && (
        <section className="space-y-2">
          <h3 className="font-semibold">Forensic notes</h3>
          <div className="grid gap-2 sm:grid-cols-2">
            {parsed.diagnostics.map((diagnostic) => (
              <div
                key={`${diagnostic.code}-${diagnostic.start ?? -1}`}
                className="rounded-lg border p-3"
                style={{
                  borderColor: diagnostic.severity === 'error' ? 'var(--c5)' : 'var(--border)',
                  background: diagnostic.severity === 'error'
                    ? 'color-mix(in oklab, var(--c5) 10%, var(--surface))'
                    : 'var(--surface-2)',
                }}
              >
                <div className="flex items-center justify-between gap-2 font-mono">
                  <span>{diagnostic.code}</span>
                  <span className="text-[var(--muted)]">{diagnostic.severity}</span>
                </div>
                <p className="mt-1 text-[var(--muted)]">{diagnostic.message}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
};
