import { describe, expect, it } from 'vitest';
import { detectTar, parseTar } from '../parser';
import { samples } from '../sample';

describe('USTAR archive', () => {
  const bytes = samples[0].build();

  it('recognizes the header signature', () => {
    expect(detectTar(bytes)).toBe(true);
    expect(detectTar(bytes.subarray(1))).toBe(false);
    expect(detectTar(new Uint8Array())).toBe(false);
  });

  it('maps the header, data, padding and end marker', () => {
    const result = parseTar(bytes);
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.map(r => [r.start, r.end])).toEqual([
      [0, 511], [512, 517], [518, 1023], [1024, 2047],
    ]);
    expect(result.regions[0].name).toBe('notes.txt');
    expect(result.regions[0].fields?.slice(0, 3).map(f => [f.offset, f.value])).toEqual([
      [100, '0644'], [124, '6'], [136, String(0o14524770400)],
    ]);
  });

  it('locates a stale checksum', () => {
    expect(parseTar(samples[1].build()).diagnostics[0]).toMatchObject({
      code: 'checksum', start: 148, end: 155,
    });
  });

  it('keeps every truncated prefix in bounds', () => {
    for (let length = 0; length < bytes.length; length++) {
      const result = parseTar(bytes.subarray(0, length));
      expect(result.diagnostics.length).toBeGreaterThan(0);
      expect(result.regions.every(r => r.start >= 0 && r.start <= r.end && r.end < length)).toBe(true);
    }
  });
});
