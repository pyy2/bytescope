import { expect, it } from 'vitest';
import { detectDex, parseDex } from '../parser';
import { samples } from '../sample';

const clean = samples[0].build();

it('recognizes the full versioned magic', () => {
  expect(detectDex(clean)).toBe(true);
  expect(detectDex(clean.subarray(1))).toBe(false);
  expect(detectDex(clean.subarray(0, 7))).toBe(false);
});

it('maps all identifier pools and decodes the directory', () => {
  const parsed = parseDex(clean);
  expect(parsed.diagnostics).toEqual([]);
  expect(parsed.regions.slice(1, 6).map(r => [r.start, r.end])).toEqual([
    [112, 131], [132, 143], [144, 155], [156, 163], [164, 171],
  ]);
  expect(parsed.regions[0].fields).toContainEqual({
    key: 'Method IDs offset', offset: 92, length: 4, value: '164',
  });
});

it('locates the damaged count and checksum', () => {
  expect(parseDex(samples[1].build()).diagnostics.map(d => [d.code, d.start])).toEqual([
    ['ADLER32', 8], ['SECTION_RANGE', 88],
  ]);
});

it('bounds every region for every prefix', () => {
  for (let n = 0; n <= clean.length; n++) {
    const parsed = parseDex(clean.subarray(0, n));
    expect(parsed.regions.every(r => r.start >= 0 && r.start <= r.end && r.end < n)).toBe(true);
    if (n < clean.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
  }
});
