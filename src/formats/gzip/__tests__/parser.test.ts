import { expect, it } from 'vitest';
import { gunzipSync } from 'node:zlib';
import { detect, parse } from '../parser';
import { samples } from '../sample';

it('recognizes the two-byte signature', () => {
  expect(detect(samples[0].build())).toBe(true);
  expect(detect(Uint8Array.of(31, 138))).toBe(false);
});

it('maps the named Unix member and its trailer', () => {
  const bytes = samples[0].build();
  expect(gunzipSync(bytes).toString()).toBe('ByteScope observation log\n');
  const result = parse(bytes);
  expect(result.diagnostics).toEqual([]);
  expect(result.regions.map(r => [r.start, r.end])).toEqual([
    [0, 1], [2, 2], [3, 3], [4, 7], [8, 8], [9, 9], [10, 17],
    [18, 45], [46, 49], [50, 53],
  ]);
  expect(result.regions.map(r => r.summary)).toEqual(expect.arrayContaining([
    'Unix', 'FNAME', 'log.txt', '26 bytes (mod 2³²)',
  ]));
});

it('locates the damaged optional header checksum', () => {
  expect(parse(samples[1].build()).diagnostics).toMatchObject([
    { code: 'header-crc', start: 40, end: 40 },
  ]);
});

it('keeps every region inside each truncated specimen', () => {
  for (const sample of samples) {
    const bytes = sample.build();
    for (let length = 0; length <= bytes.length; length++) {
      const result = parse(bytes.subarray(0, length));
      for (const region of result.regions) {
        expect(region.start).toBeGreaterThanOrEqual(0);
        expect(region.end).toBeGreaterThanOrEqual(region.start);
        expect(region.end).toBeLessThan(length);
      }
    }
  }
});
