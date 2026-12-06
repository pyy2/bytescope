import { expect, it } from 'vitest';
import { detectZip, parseZip } from '../parser';
import { samples } from '../sample';

it('recognizes plain and wrapped archives', () => {
  for (const sample of samples) expect(detectZip(sample.build())).toBe(true);
  expect(detectZip(new Uint8Array([80, 75, 1]))).toBe(false);
});

it('resolves the stored note and directory pointer', () => {
  const parsed = parseZip(samples[0].build());
  expect(parsed.diagnostics).toEqual([]);
  expect(parsed.regions.map(r => [r.start, r.end])).toEqual([
    [0, 37], [38, 48], [49, 102], [103, 124],
  ]);
  expect(parsed.regions[1].name).toBe('note.txt');
  expect(parsed.regions[2].fields?.[1]).toEqual({
    key: 'Compressed size', value: '11', offset: 69, length: 4,
  });
});

it('identifies both sides of the embedded archive', () => {
  expect(parseZip(samples[1].build()).diagnostics.map(d => d.code).sort())
    .toEqual(['prefix', 'suffix']);
});

it('warns on disproportionate declared expansion', () => {
  const bytes = samples[0].build();
  new DataView(bytes.buffer).setUint32(73, 20000, true);
  expect(parseZip(bytes).diagnostics.map(d => d.code)).toContain('compression-ratio');
});

it('keeps regions within every truncated input', () => {
  for (const sample of samples) {
    const bytes = sample.build();
    for (let size = 0; size <= bytes.length; size++) {
      const parsed = parseZip(bytes.subarray(0, size));
      expect(parsed.regions.every(r => r.start >= 0 && r.start <= r.end && r.end < size)).toBe(true);
    }
  }
});
