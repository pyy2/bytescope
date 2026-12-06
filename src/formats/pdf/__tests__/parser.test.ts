import { describe, expect, it } from 'vitest';
import { detectPdf, parsePdf } from '../parser';
import { samples } from '../sample';

describe('PDF Document', () => {
  const page = samples[0].build();
  it('recognizes PDF magic', () => {
    expect(detectPdf(page)).toBe(true);
    expect(detectPdf(page.subarray(1))).toBe(false);
  });

  it('indexes the page and its drawing stream', () => {
    const parsed = parsePdf(page);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[0]).toMatchObject({
      start: 0, end: 7, fields: [{ key: 'Version', value: '1.4', offset: 5, length: 3 }],
    });
    expect(parsed.regions[1]).toMatchObject({ start: 9, name: 'Object 1 · 0' });
    const stream = parsed.regions.find(r => r.category === 'payload')!;
    expect(new TextDecoder().decode(page.subarray(stream.start, stream.end + 1)))
      .toBe('0.2 0.5 0.8 rg 20 20 80 50 re f\n');
  });

  it('locates retained personal and trailing data', () => {
    const parsed = parsePdf(samples[1].build());
    expect(parsed.diagnostics.map(d => d.code)).toEqual(['retained-author', 'after-eof']);
  });

  it('keeps region bounds valid for every truncation', () => {
    for (let length = 0; length <= page.length; length++) {
      const parsed = parsePdf(page.subarray(0, length));
      expect(parsed.regions.every(r => 0 <= r.start && r.start <= r.end && r.end < length)).toBe(true);
    }
  });
});
