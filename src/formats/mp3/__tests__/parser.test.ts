import { describe, expect, it } from 'vitest';
import { detectMp3, parseMp3, type Mp3Data } from '../parser';
import { buildMp3ForensicSample, buildMp3Sample, mp3Samples } from '../sample';

describe('MP3 parser', () => {
  it('detects ID3, MPEG sync and the mp3 extension', () => {
    expect(detectMp3(buildMp3Sample())).toBe(true);
    expect(detectMp3(new Uint8Array([0xff, 0xfb]))).toBe(true);
    expect(detectMp3(new Uint8Array([1, 2, 3]), 'recording.MP3')).toBe(true);
    expect(detectMp3(new Uint8Array([1, 2, 3]), 'recording.wav')).toBe(false);
    expect(detectMp3(new Uint8Array([1, 2, 3]))).toBe(false);
  });

  it('decodes ID3 text, APIC and exact MPEG frame offsets', () => {
    const parsed = parseMp3(buildMp3Sample());
    const data = parsed.data as Mp3Data;

    expect(data.id3Version).toBe('2.4.0');
    expect(data.title).toBe('Night Flight');
    expect(data.artist).toBe('Aster');
    expect(data.id3Frames.map((frame) => [frame.id, frame.start, frame.end])).toEqual([
      ['TIT2', 10, 32],
      ['TPE1', 33, 48],
      ['APIC', 49, 81],
    ]);
    expect(data.id3Frames[2]).toMatchObject({
      mimeType: 'image/jpeg',
      pictureType: 3,
      description: 'cover',
      imageBytes: 4,
    });
    expect(data.mpegFrames.map((frame) => [frame.start, frame.size, frame.bitrateKbps, frame.sampleRate])).toEqual([
      [82, 417, 128, 44100],
      [499, 626, 192, 44100],
      [1125, 313, 96, 44100],
    ]);
    expect(parsed.diagnostics).toHaveLength(0);
  });

  it('reports oversized artwork and truncated MPEG audio in the forensic fixture', () => {
    const parsed = parseMp3(buildMp3ForensicSample());
    const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);

    expect(codes).toContain('APIC_ARTWORK_BLOAT');
    expect(codes).toContain('TRUNCATED_MPEG_FRAME');
    expect(parsed.bloat.some((slice) => slice.hint?.includes('Large embedded album art'))).toBe(true);
  });

  it('survives empty input and every truncation of the canonical fixture', () => {
    expect(() => parseMp3(new Uint8Array())).not.toThrow();
    const bytes = mp3Samples[0].build();
    for (let length = 0; length <= bytes.length; length++) {
      const parsed = parseMp3(bytes.subarray(0, length));
      expect(parsed).toBeDefined();
      for (const region of parsed.regions) {
        expect(region.start).toBeGreaterThanOrEqual(0);
        expect(region.end).toBeGreaterThanOrEqual(region.start);
        expect(region.end).toBeLessThan(length);
      }
    }
  });
});
