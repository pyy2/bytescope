import { describe, expect, it } from 'vitest';
import { detectPE, parsePE } from '../parser';
import { samples } from '../sample';

describe('PE images', () => {
  const clean = samples[0].build();
  it('recognizes DOS magic', () => {
    expect(detectPE(clean)).toBe(true);
    expect(detectPE(clean.subarray(1))).toBe(false);
  });
  it('follows the pointer through the headers and section records', () => {
    const parsed = parsePE(clean);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.start, r.end])).toEqual([
      [0, 59], [60, 63], [64, 127], [128, 131], [132, 151], [152, 375],
      [376, 415], [512, 1023], [416, 455], [1024, 1535], [456, 495], [1536, 2047],
    ]);
    expect(parsed.regions[5].fields?.[1]).toEqual({
      key: 'Entry point RVA', offset: 168, length: 4, value: '0x1000',
    });
  });
  it('locates the broken resource mapping', () => {
    expect(parsePE(samples[1].build()).diagnostics[0]).toMatchObject({ code: 'raw-short', start: 476 });
  });
  it('keeps regions inside every truncated view', () => {
    for (let n = 0; n <= clean.length; n++) {
      const parsed = parsePE(clean.subarray(0, n));
      expect(parsed.regions.every(r => r.start >= 0 && r.start <= r.end && r.end < n)).toBe(true);
    }
  });
});
