import { describe, expect, it } from 'vitest';
import { detect, parse } from '../parser';
import { samples } from '../sample';

describe('Mach-O', () => {
  it('recognizes both signatures', () => {
    for (const sample of samples) expect(detect(sample.build())).toBe(true);
    expect(detect(new Uint8Array(32))).toBe(false);
  });

  it('maps the ARM64 bundle', () => {
    const parsed = parse(samples[0].build());
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.start, r.end, r.name])).toEqual([
      [0, 31, 'arm64 header'], [32, 103, 'LC_SEGMENT_64'], [104, 143, 'LC_LOAD_DYLIB'],
    ]);
    expect(parsed.regions[1].summary).toBe('__TEXT');
    expect(parsed.regions[1].fields?.[1].value).toBe('0x4000');
    expect(parsed.regions[2].summary).toBe('/usr/lib/a');
  });

  it('locates the clipped Intel slice descriptor', () => {
    expect(parse(samples[1].build()).diagnostics).toMatchObject([{ code: 'slice-range', start: 36 }]);
  });

  it('keeps every region inside every prefix', () => {
    for (const sample of samples) {
      const bytes = sample.build();
      for (let length = 0; length <= bytes.length; length++) {
        for (const region of parse(bytes.subarray(0, length)).regions) {
          expect(region.start >= 0 && region.start <= region.end && region.end < length).toBe(true);
        }
      }
    }
  });
});
