import { describe, expect, it } from 'vitest';
import { detectWav, parseWav, type WavParsedData } from '../parser';
import { buildWavForensicSample, buildWavSample } from '../sample';

describe('WAV parser', () => {
  it('detects RIFF/WAVE magic and the wav extension', () => {
    expect(detectWav(buildWavSample())).toBe(true);
    expect(detectWav(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))).toBe(false);
    expect(detectWav(new Uint8Array([1, 2]), 'recording.WAV')).toBe(true);
    expect(detectWav(new Uint8Array([1, 2]), 'recording.mp3')).toBe(false);
  });

  it('decodes exact canonical chunk offsets, format fields, INFO metadata, and PCM bins', () => {
    const bytes = buildWavSample();
    const parsed = parseWav(bytes);
    const data = parsed.data as WavParsedData;

    expect(bytes.length).toBe(140);
    expect(data.riffSize).toBe(132);
    expect(data.riffEnd).toBe(140);
    expect(data.chunks.map(({ id, start, end, dataStart, declaredSize }) => [id, start, end, dataStart, declaredSize])).toEqual([
      ['fmt ', 12, 35, 20, 16],
      ['LIST', 36, 67, 44, 24],
      ['data', 68, 139, 76, 64],
    ]);
    expect(data.format).toMatchObject({
      formatTag: 1,
      formatName: 'PCM',
      channels: 2,
      sampleRate: 8000,
      byteRate: 32000,
      blockAlign: 4,
      bitsPerSample: 16,
    });
    expect(data.listEntries).toEqual([
      { chunkId: 'INAM', value: 'Tone 440 Hz', start: 48, end: 67 },
    ]);
    expect(data.dataBytes).toBe(64);
    expect(data.frameCount).toBe(16);
    expect(data.wavePoints).toHaveLength(16);
    expect(data.wavePoints[0]).toMatchObject({ frameStart: 0, frameEnd: 0, start: 76, end: 79 });
    expect(data.wavePoints[1].channels[0].max).toBeCloseTo(12539 / 32768, 5);
    expect(parsed.diagnostics).toHaveLength(0);
  });

  it('reports RIFF length and block alignment faults in the forensic specimen', () => {
    const parsed = parseWav(buildWavForensicSample());
    const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);

    expect(codes).toContain('TRUNCATED_RIFF');
    expect(codes).toContain('INVALID_BLOCK_ALIGN');
    expect(parsed.diagnostics.find((diagnostic) => diagnostic.code === 'TRUNCATED_RIFF')).toMatchObject({
      severity: 'error',
      start: 4,
      end: 139,
    });
  });

  it('never throws for empty input or any canonical truncation', () => {
    const bytes = buildWavSample();
    expect(() => parseWav(new Uint8Array())).not.toThrow();
    for (let length = 0; length <= bytes.length; length++) {
      expect(() => parseWav(bytes.subarray(0, length))).not.toThrow();
    }
  });
});
