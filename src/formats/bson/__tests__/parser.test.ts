import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BsonLens } from '../Lens';
import type { ByteRegion } from '../../../core/types';
import { detectBson, parseBson } from '../parser';
import { bsonSamples } from '../sample';

const clean = bsonSamples[0].build();
const damaged = bsonSamples[1].build();

function checkBounds(regions: ByteRegion[], start: number, end: number) {
  for (const r of regions) {
    expect(r.start).toBeGreaterThanOrEqual(start);
    expect(r.end).toBeGreaterThanOrEqual(r.start);
    expect(r.end).toBeLessThanOrEqual(end);
    for (const f of r.fields ?? []) {
      expect(f.offset).toBeGreaterThanOrEqual(r.start);
      expect(f.offset! + f.length! - 1).toBeLessThanOrEqual(r.end);
    }
    checkBounds(r.children ?? [], r.start, r.end);
  }
}

describe('MongoDB BSON', () => {
  it('recognizes complete document frames and collection dumps independent of filename', () => {
    expect(detectBson(clean)).toBe(true);
    expect(detectBson(Uint8Array.of(5, 0, 0, 0, 0), 'empty.BSON')).toBe(true);
    const padded = Uint8Array.of(77, ...clean, ...clean, 77);
    const dump = padded.subarray(1, -1);
    expect(detectBson(dump, 'dump.bin')).toBe(true);
    expect(parseBson(dump).regions[1]).toMatchObject({ start: clean.length, end: 2 * clean.length - 1 });
  });

  it('rejects invalid element framing, malformed sizes, trailing junk and foreign signatures', () => {
    for (const bytes of [
      [], [0, 0, 0, 0, 0], [5, 0, 0, 0, 1], [6, 0, 0, 0, 0, 0],
      [7, 0, 0, 0, 0xab, 0, 0], [...clean, 0], [...damaged],
      [0x89, 80, 78, 71, 13, 10, 26, 10], [0, 97, 115, 109, 0],
      [0x50, 0x4b, 3, 4, 0], [0x7f, 69, 76, 70, 0],
      new TextEncoder().encode('%PDF-1.7'), new TextEncoder().encode('SQLite format 3\0'),
    ]) {
      expect(detectBson(Uint8Array.from(bytes), 'unknown.bin')).toBe(false);
      expect(detectBson(Uint8Array.from(bytes), 'claimed.bson')).toBe(false);
    }
  });

  it('maps nested station readings and type tags to exact wire offsets', () => {
    const result = parseBson(clean);
    expect(result.diagnostics).toEqual([]);
    const [root] = result.regions;
    expect(root).toMatchObject({ start: 0, end: 98 });
    expect(root.fields).toContainEqual({ key: 'Document length', value: '99', offset: 0, length: 4 });
    const [id, station, reading] = root.children!;
    expect(id).toMatchObject({ name: '_id', start: 4, end: 20, summary: '65bd12a091d2030c8b000001' });
    expect(id.fields?.[0]).toEqual({ key: 'Type', value: 'ObjectId · 0x07', offset: 4, length: 1 });
    expect(station).toMatchObject({ name: 'station', start: 21, end: 41, summary: 'Reef 04' });
    expect(reading).toMatchObject({ name: 'reading', start: 42, end: 97 });
    const [temp, depths] = reading.children!;
    expect(temp.fields).toContainEqual({ key: 'Value', value: '21.75', offset: 62, length: 8 });
    expect(depths).toMatchObject({
      name: 'depths', start: 70, end: 96,
      children: [
        { name: '0', start: 82, end: 88, summary: '12' },
        { name: '1', start: 89, end: 95, summary: '36' },
      ],
    });
    checkBounds(result.regions, 0, 98);
  });

  it('locates a forged string length and resumes at the next sibling', () => {
    const result = parseBson(damaged);
    expect(result.diagnostics).toMatchObject([{ code: 'STRING_LENGTH', start: 23, end: 26 }]);
    expect(result.regions[0].children?.[1]).toMatchObject({ name: 'online', start: 32, summary: 'true' });
  });

  it('diagnoses malformed nested length, array index, terminator and UTF-8 at the source', () => {
    for (const [offset, byte, code] of [
      [51, 255, 'DOCUMENT_LENGTH'], [83, 49, 'ARRAY_INDEX'],
      [96, 1, 'DOCUMENT_TERMINATOR'], [34, 255, 'INVALID_UTF8'],
    ] as const) {
      const bytes = clean.slice();
      bytes[offset] = byte;
      expect(parseBson(bytes).diagnostics).toContainEqual(expect.objectContaining({ code, start: offset }));
    }
  });

  it('syncs document navigation and field offsets with byte selection', () => {
    const parsed = parseBson(clean);
    const onSelect = vi.fn();
    const lensAt = (regionId: string, byte: number) => createElement(BsonLens, {
      parsed, bytes: clean, onSelect,
      selection: { regionId, activeBytes: [byte], hoverByte: null },
    });
    const lens = render(lensAt('document-0', 0));
    fireEvent.click(lens.getByRole('button', { name: /reading Document/ }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'element-42', activeBytes: [42] });

    lens.rerender(lensAt('element-55', 65));
    expect(lens.getByRole('button', { name: /tempC Double/ }).getAttribute('aria-pressed')).toBe('true');
    expect(lens.getByRole('navigation').textContent).toContain('reading');
    fireEvent.click(lens.getByRole('button', { name: /Value · 8 B/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'element-55', activeBytes: [62] });
    lens.unmount();
  });

  it('keeps all regions and diagnostics in bounds for every fixture prefix', () => {
    for (const fixture of [clean, damaged]) {
      for (let end = 0; end <= fixture.length; end++) {
        const bytes = fixture.subarray(0, end);
        const parsed = parseBson(bytes);
        if (end < fixture.length) {
          expect(parsed.diagnostics.length).toBeGreaterThan(0);
          expect(detectBson(bytes, 'record.bson')).toBe(false);
        }
        checkBounds(parsed.regions, 0, end - 1);
        for (const d of parsed.diagnostics) {
          if (!end) expect(d.start).toBeUndefined();
          else {
            expect(d.start).toBeGreaterThanOrEqual(0);
            expect(d.end).toBeLessThan(end);
          }
        }
      }
    }
  });
});
