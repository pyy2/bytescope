import { describe, expect, it } from 'vitest';
import { detectMidi, parseMidi, type MidiParsedData } from '../parser';
import { buildCanonicalMidiSample, buildForensicMidiSample, midiSamples } from '../sample';

describe('MIDI Sequence parser', () => {
  it('detects the MThd signature and MIDI file extensions', () => {
    const canonical = buildCanonicalMidiSample();

    expect(detectMidi(canonical)).toBe(true);
    expect(detectMidi(new Uint8Array([0x00, 0x01, 0x02, 0x03]), 'SONG.MIDI')).toBe(true);
    expect(detectMidi(new Uint8Array(), 'song.mid')).toBe(true);
    expect(detectMidi(new Uint8Array([0x00, 0x01, 0x02, 0x03]), 'song.wav')).toBe(false);
    expect(detectMidi(new Uint8Array())).toBe(false);
  });

  it('decodes exact header, chunk, note-event, and paired-note offsets for the canonical sample', () => {
    const bytes = buildCanonicalMidiSample();
    const parsed = parseMidi(bytes);
    const data = parsed.data as MidiParsedData;
    const trackRegion = parsed.regions.find((region) => region.id === 'midi-track-0');

    expect(bytes.length).toBe(51);
    expect(parsed.formatId).toBe('midi');
    expect(parsed.diagnostics).toEqual([]);
    expect(data.formatType).toBe(0);
    expect(data.declaredTrackCount).toBe(1);
    expect(data.division).toEqual({ mode: 'ppq', raw: 480, ticksPerQuarter: 480 });
    expect(parsed.regions[0]).toMatchObject({ id: 'midi-header', start: 0, end: 13 });
    expect(trackRegion).toMatchObject({ id: 'midi-track-0', name: 'Piano', start: 14, end: 50 });
    expect(data.tracks[0].events.map((event) => [event.kind, event.startByte, event.endByte])).toEqual([
      ['meta', 22, 30],
      ['note-on', 31, 34],
      ['note-off', 35, 38],
      ['note-on', 39, 42],
      ['note-off', 43, 46],
      ['meta', 47, 50],
    ]);
    expect(data.notes).toEqual([
      expect.objectContaining({ pitch: 60, velocity: 96, startTick: 0, endTick: 96, onStart: 31, offStart: 35, complete: true }),
      expect.objectContaining({ pitch: 64, velocity: 88, startTick: 96, endTick: 192, onStart: 39, offStart: 43, complete: true }),
    ]);
    expect(midiSamples).toHaveLength(2);
  });

  it('reports truncated track, delta-time, and declared track-count anomalies', () => {
    const parsed = parseMidi(buildForensicMidiSample());
    const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);
    const data = parsed.data as MidiParsedData;

    expect(codes).toContain('TRUNCATED_TRACK_CHUNK');
    expect(codes).toContain('TRUNCATED_DELTA_TIME');
    expect(codes).toContain('TRACK_COUNT_MISMATCH');
    expect(codes).toContain('UNMATCHED_NOTE_ON');
    expect(data.tracks).toHaveLength(1);
    expect(data.notes[0]).toMatchObject({ pitch: 60, complete: false, onStart: 22 });
  });

  it('never throws for empty input or any truncated prefix of the canonical sample', () => {
    const bytes = buildCanonicalMidiSample();

    for (let length = 0; length <= bytes.length; length++) {
      expect(() => parseMidi(bytes.slice(0, length))).not.toThrow();
      const parsed = parseMidi(bytes.slice(0, length));
      expect(parsed.formatId).toBe('midi');
      expect(Array.isArray(parsed.regions)).toBe(true);
      expect(Array.isArray(parsed.diagnostics)).toBe(true);
    }
  });
});
