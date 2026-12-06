import React, { useState } from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { MidiNote, MidiParsedData } from './parser';

const VIEW_WIDTH = 1000;
const VIEW_HEIGHT = 356;
const PITCH_TOP = 44;
const PITCH_ROW_HEIGHT = 2;
const PITCH_COUNT = 128;
const PIANO_X = 76;
const ROLL_RIGHT = 984;

function pitchName(pitch: number): string {
  const names = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  return `${names[pitch % 12]}${Math.floor(pitch / 12) - 1}`;
}

function midiColor(trackIndex: number): string {
  return `var(--c${(trackIndex % 8) + 1})`;
}

function byteRange(start: number, end: number): number[] {
  const bytes: number[] = [];
  for (let offset = start; offset <= end; offset++) bytes.push(offset);
  return bytes;
}

export const MidiLens: React.FC<LensProps> = ({ parsed, selection, onSelect }) => {
  const data = parsed.data as MidiParsedData | undefined;
  const tracks = data?.tracks ?? [];
  const notes = data?.notes ?? [];
  const division = data?.division;
  const ppq = division?.mode === 'ppq' ? division.ticksPerQuarter ?? 0 : 0;
  const latestTick = Math.max(0, ...tracks.map((track) => track.endTick));
  const minimumSpan = ppq > 0 ? ppq * 2 : 120;
  const viewEndTick = Math.max(latestTick, minimumSpan, 1);
  const plotWidth = ROLL_RIGHT - PIANO_X;
  const [hiddenTracks, setHiddenTracks] = useState<Set<number>>(() => new Set());
  const visibleNotes = notes.filter((note) => !hiddenTracks.has(note.trackIndex));
  const selectedNote = notes.find((note) =>
    selection.regionId === note.startRegionId ||
    selection.regionId === note.endRegionId ||
    selection.activeBytes.includes(note.onStart) ||
    (note.offStart !== null && selection.activeBytes.includes(note.offStart)),
  );
  const tickStep = ppq > 0 ? ppq : Math.max(1, Math.round(viewEndTick / 8));
  const gridCount = Math.min(64, Math.ceil(viewEndTick / tickStep));
  const timeSignature = data?.timeSignatures[0];
  const beatsPerBar = timeSignature && timeSignature.denominator > 0
    ? (timeSignature.numerator * 4) / timeSignature.denominator
    : 4;
  const ticksPerBar = ppq > 0 ? Math.max(1, ppq * beatsPerBar) : 0;
  const tempos = data?.tempos ?? [];

  const selectBytes = (note: MidiNote) => {
    const activeBytes = byteRange(note.onStart, note.onEnd);
    if (note.offStart !== null && note.offEnd !== null) {
      activeBytes.push(...byteRange(note.offStart, note.offEnd));
    }
    onSelect({ regionId: note.startRegionId, activeBytes });
  };

  return (
    <section className="space-y-3 text-xs" aria-label="MIDI sequence visualizer">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-semibold">MIDI sequence · piano roll</div>
          <div className="mt-0.5 text-[var(--muted)]">
            {data?.formatType === null || data?.formatType === undefined
              ? 'Format unknown'
              : `Type ${data.formatType}`}
            {' · '}
            {division?.mode === 'ppq'
              ? `${division.ticksPerQuarter} ticks / quarter`
              : division?.mode === 'smpte'
                ? `${division.framesPerSecond} fps · ${division.ticksPerFrame} ticks / frame`
                : 'Time division unavailable'}
            {' · '}
            {notes.length} note{notes.length === 1 ? '' : 's'}
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {parsed.regions.filter((region) => region.id === 'midi-header' || region.id.startsWith('midi-track-')).map((region) => {
            const active = selection.regionId === region.id;
            const color = regionColorVar(region.colorIndex);
            return (
              <button
                key={region.id}
                type="button"
                onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}
                className="rounded border px-2 py-1 font-mono"
                style={{
                  color: 'var(--text)',
                  borderColor: color,
                  backgroundColor: `color-mix(in oklab, ${color} ${active ? '28%' : '12%'}, var(--surface))`,
                }}
              >
                {region.name === 'MThd Header' ? 'MThd header' : region.name}
              </button>
            );
          })}
        </div>
      </div>

      {tracks.length > 0 ? (
        <div className="overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface)]">
          <svg
            viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
            className="block min-w-[760px] w-full"
            role="group"
            aria-label="Interactive MIDI piano roll. Select a note to inspect its note-on and note-off bytes."
            onClick={() => onSelect({ regionId: null, activeBytes: [] })}
          >
            <rect x="0" y="0" width={VIEW_WIDTH} height={VIEW_HEIGHT} fill="var(--surface)" />
            <text x="14" y="23" fill="var(--muted)" fontSize="11" fontFamily="monospace">PITCH</text>
            <text x={PIANO_X} y="23" fill="var(--muted)" fontSize="11" fontFamily="monospace">TICK / BEAT</text>

            {Array.from({ length: PITCH_COUNT }, (_, pitch) => {
              const y = PITCH_TOP + (127 - pitch) * PITCH_ROW_HEIGHT;
              const keyClass = pitch % 12;
              const blackKey = [1, 3, 6, 8, 10].includes(keyClass);
              const octave = pitch % 12 === 0;
              return (
                <g key={`pitch-${pitch}`}>
                  {blackKey && (
                    <rect
                      x={PIANO_X}
                      y={y}
                      width={plotWidth}
                      height={PITCH_ROW_HEIGHT}
                      fill="color-mix(in oklab, var(--surface-2) 78%, var(--text) 4%)"
                    />
                  )}
                  <line
                    x1={PIANO_X}
                    x2={ROLL_RIGHT}
                    y1={y + PITCH_ROW_HEIGHT}
                    y2={y + PITCH_ROW_HEIGHT}
                    stroke={octave ? 'var(--border)' : 'color-mix(in oklab, var(--border) 45%, transparent)'}
                    strokeWidth={octave ? 0.8 : 0.35}
                  />
                  {octave && (
                    <text
                      x="64"
                      y={y + 1.8}
                      fill="var(--muted)"
                      fontSize="8"
                      textAnchor="end"
                      fontFamily="monospace"
                    >
                      {pitchName(pitch)}
                    </text>
                  )}
                </g>
              );
            })}

            {Array.from({ length: gridCount + 1 }, (_, index) => {
              const tick = Math.min(viewEndTick, index * tickStep);
              const x = PIANO_X + (tick / viewEndTick) * plotWidth;
              const barLine = ticksPerBar > 0 && tick % ticksPerBar === 0;
              return (
                <g key={`tick-${index}`}>
                  <line
                    x1={x}
                    x2={x}
                    y1={PITCH_TOP - 4}
                    y2={PITCH_TOP + PITCH_COUNT * PITCH_ROW_HEIGHT}
                    stroke={barLine ? 'var(--border)' : 'color-mix(in oklab, var(--border) 52%, transparent)'}
                    strokeWidth={barLine ? 1.2 : 0.55}
                  />
                  <text
                    x={x + 3}
                    y={PITCH_TOP + PITCH_COUNT * PITCH_ROW_HEIGHT + 19}
                    fill={barLine ? 'var(--text)' : 'var(--muted)'}
                    fontSize="9"
                    fontFamily="monospace"
                  >
                    {ppq > 0 ? `${Math.floor(tick / ticksPerBar) + 1}.${Math.floor((tick % ticksPerBar) / ppq) + 1}` : tick}
                  </text>
                </g>
              );
            })}

            {visibleNotes.map((note) => {
              const startX = PIANO_X + (note.startTick / viewEndTick) * plotWidth;
              const endX = PIANO_X + (Math.max(note.startTick + 1, note.endTick) / viewEndTick) * plotWidth;
              const y = PITCH_TOP + (127 - note.pitch) * PITCH_ROW_HEIGHT + 0.15;
              const width = Math.max(2, endX - startX);
              const selected =
                selection.regionId === note.startRegionId ||
                selection.regionId === note.endRegionId ||
                selection.activeBytes.includes(note.onStart) ||
                (note.offStart !== null && selection.activeBytes.includes(note.offStart)) ||
                selection.hoverByte === note.onStart;
              const color = midiColor(note.trackIndex);
              return (
                <g
                  key={note.id}
                  role="button"
                  tabIndex={0}
                  aria-label={`${pitchName(note.pitch)}, velocity ${note.velocity}, tick ${note.startTick} to ${note.endTick}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    selectBytes(note);
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      event.stopPropagation();
                      selectBytes(note);
                    }
                  }}
                  onMouseEnter={() => onSelect({ hoverByte: note.onStart })}
                  onMouseLeave={() => onSelect({ hoverByte: null })}
                  style={{ cursor: 'pointer', outline: 'none' }}
                >
                  <rect
                    x={startX}
                    y={y}
                    width={width}
                    height={PITCH_ROW_HEIGHT - 0.3}
                    rx="1"
                    fill={color}
                    fillOpacity={selected ? 0.96 : 0.72}
                    stroke={selected ? 'var(--text)' : `color-mix(in oklab, ${color} 72%, var(--border))`}
                    strokeWidth={selected ? 1.1 : 0.45}
                  />
                  {width > 34 && (
                    <text
                      x={startX + 4}
                      y={y + 1.55}
                      fill="var(--surface)"
                      fontSize="7"
                      fontFamily="monospace"
                      pointerEvents="none"
                    >
                      {pitchName(note.pitch)}
                    </text>
                  )}
                </g>
              );
            })}

            <line
              x1={PIANO_X}
              x2={PIANO_X}
              y1={PITCH_TOP - 4}
              y2={PITCH_TOP + PITCH_COUNT * PITCH_ROW_HEIGHT}
              stroke="var(--border)"
              strokeWidth="1"
            />
          </svg>
        </div>
      ) : (
        <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-2)] px-4 py-8 text-center text-[var(--muted)]">
          No complete MTrk chunks are available for the piano roll.
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        {tracks.map((track) => {
          const hidden = hiddenTracks.has(track.index);
          const color = midiColor(track.index);
          const selected = selection.regionId === track.regionId;
          return (
            <button
              key={track.regionId}
              type="button"
              onClick={() => {
                setHiddenTracks((current) => {
                  const next = new Set(current);
                  if (next.has(track.index)) next.delete(track.index);
                  else next.add(track.index);
                  return next;
                });
                onSelect({ regionId: track.regionId, activeBytes: [track.start] });
              }}
              className="rounded-md border px-2 py-1"
              style={{
                color: hidden ? 'var(--muted)' : 'var(--text)',
                borderColor: selected ? color : 'var(--border)',
                backgroundColor: hidden ? 'var(--surface-2)' : `color-mix(in oklab, ${color} 12%, var(--surface))`,
              }}
              aria-pressed={!hidden}
            >
              <span className="mr-1.5 inline-block h-2 w-2 rounded-sm" style={{ backgroundColor: color }} />
              {track.name}
              <span className="ml-1.5 font-mono text-[var(--muted)]">{track.notes.length}</span>
            </button>
          );
        })}
      </div>

      <div className="grid gap-2 sm:grid-cols-3">
        <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
          <div className="text-[var(--muted)]">Selected note</div>
          <div className="mt-1 font-mono">
            {selectedNote
              ? `${pitchName(selectedNote.pitch)} · ch ${selectedNote.channel + 1} · ${selectedNote.startTick}–${selectedNote.endTick} ticks`
              : 'Select a note in the roll'}
          </div>
          {selectedNote && (
            <div className="mt-1 text-[var(--muted)]">
              On {hexOffset(selectedNote.onStart, 4)}
              {selectedNote.offStart !== null ? ` · off ${hexOffset(selectedNote.offStart, 4)}` : ' · note-off missing'}
            </div>
          )}
        </div>
        <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
          <div className="text-[var(--muted)]">Tempo map</div>
          <div className="mt-1 font-mono">
            {tempos.length > 0
              ? tempos.slice(0, 3).map((tempo) => `${Math.round(60_000_000 / tempo.microsecondsPerQuarter)} BPM @ ${tempo.tick}`).join(' · ')
              : 'No tempo events decoded'}
          </div>
        </div>
        <div className="rounded-md border border-[var(--border)] bg-[var(--surface-2)] px-3 py-2">
          <div className="text-[var(--muted)]">Selection sync</div>
          <div className="mt-1 font-mono">
            {selection.activeBytes.length > 0
              ? `${selection.activeBytes.length} byte(s) · ${hexOffset(Math.min(...selection.activeBytes), 4)}`
              : 'Choose a header, track, or note'}
          </div>
        </div>
      </div>
    </section>
  );
};
