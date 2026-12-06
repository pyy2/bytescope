import { describe, expect, it } from 'vitest';
import { format } from '../index';
import { parseIco, type IconData } from '../parser';
import { icoSamples } from '../sample';

const clean = icoSamples[0].build;
const damaged = icoSamples[1].build;

describe('Windows icon containers', () => {
  it('recognizes both signatures independently of the extension', () => {
    expect(format.detect(clean(), 'icon.bin')).toBe(true);
    expect(format.detect(Uint8Array.of(0, 0, 2, 0), 'pointer.cur')).toBe(true);
    for (const prefix of [[], [0, 0, 1], [0, 0, 3, 0], [0, 0, 1, 1], [137, 80, 78, 71]]) {
      expect(format.detect(Uint8Array.from(prefix), 'fake.ico')).toBe(false);
    }
  });

  it('maps both directory entries and embedded images at exact file-relative offsets', () => {
    const bytes = clean();
    const backing = new Uint8Array(bytes.length + 11);
    backing.set(bytes, 7);
    const parsed = parseIco(backing.subarray(7, 7 + bytes.length));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['icondir', 0, 5], ['entry-0', 6, 21], ['entry-1', 22, 37],
      ['image-0', 38, 1165], ['image-1', 1166, 1347],
    ]);
    expect(parsed.regions[0].fields?.map(f => f.value)).toEqual(['0', '1', '2']);
    const [dib, png] = (parsed.data as IconData).entries;
    expect(dib.record.fields?.map(f => [f.value, f.offset, f.length])).toEqual([
      ['16', 6, 1], ['16', 7, 1], ['0', 8, 1], ['0', 9, 1], ['1', 10, 2],
      ['32', 12, 2], ['1128', 14, 4], ['38', 18, 4],
    ]);
    expect(dib.image).toMatchObject({ encoding: 'BMP (DIB)', width: 16, height: 16 });
    expect(dib.image.fields[2]).toMatchObject({ value: '32', offset: 46, length: 4 });
    expect(png.image).toMatchObject({ encoding: 'PNG', width: 32, height: 32 });
    expect(png.image.fields[0]).toMatchObject({ value: '32', offset: 1182, length: 4 });
  });

  it('locates the broken pointer and the orphaned PNG', () => {
    const parsed = parseIco(damaged());
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({ code: 'INVALID_OFFSET', start: 34, end: 37 }),
      expect.objectContaining({ code: 'UNREFERENCED_DATA', start: 1166, end: 1347 }),
    ]);
    expect((parsed.data as IconData).entries[1].payload).toBeUndefined();
  });

  it('decodes cursor hotspots and the 256-pixel dimension sentinel', () => {
    const bytes = clean();
    bytes[2] = 2;
    bytes[6] = 0;
    const parsed = parseIco(bytes);
    const entry = (parsed.data as IconData).entries[0];
    expect(entry.width).toBe(256);
    expect(entry.record.fields?.slice(4, 6).map(f => [f.key, f.value])).toEqual([
      ['Hotspot X', '1'], ['Hotspot Y', '32'],
    ]);
    expect(parsed.diagnostics.map(d => d.code)).toContain('INVALID_HOTSPOT');
    expect(parsed.diagnostics.map(d => d.code)).toContain('SIZE_MISMATCH');
  });

  it('counts overlapping image bytes only once', () => {
    const bytes = clean();
    bytes.copyWithin(22, 6, 22);
    const parsed = parseIco(bytes);
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'SHARED_BYTES', start: 38, end: 1165,
    }));
    expect(parsed.bloat.reduce((sum, part) => sum + part.bytes, 0)).toBe(bytes.length);
  });

  it('bounds regions, fields and diagnostics for every truncated prefix', () => {
    const bytes = clean();
    for (let length = 0; length <= bytes.length; length++) {
      const parsed = parseIco(bytes.subarray(0, length));
      expect(parsed.diagnostics.length > 0).toBe(length < bytes.length);
      for (const region of parsed.regions) {
        expect(region.start >= 0 && region.end >= region.start && region.end < length).toBe(true);
        for (const field of region.fields ?? []) {
          expect(field.offset! >= region.start && field.offset! + field.length! <= region.end + 1).toBe(true);
        }
      }
      for (const diagnostic of parsed.diagnostics) {
        if (length === 0) expect(diagnostic.start).toBeUndefined();
        else expect(diagnostic.start! >= 0 && diagnostic.end! >= diagnostic.start! && diagnostic.end! < length).toBe(true);
      }
    }
  });
});
