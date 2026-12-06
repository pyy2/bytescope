import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';

const [station, capture] = format.samples;

describe('MessagePack detection', () => {
  it('validates the whole frame and requires context for ambiguous scalars', () => {
    expect(format.detect(station.build())).toBe(true);
    expect(format.detect(capture.build(), capture.fileName)).toBe(true);
    expect(format.detect(Uint8Array.of(0xc0), 'value.MP')).toBe(true);
    expect(format.detect(Uint8Array.of(0xc0))).toBe(false);
    expect(format.detect(Uint8Array.of(0x80))).toBe(false);
    for (const bytes of [[], [0xc1], [0x81, 1], [0x91, 1, 2], [0xd9, 4, 65]]) {
      expect(format.detect(Uint8Array.from(bytes), 'value.msgpack')).toBe(false);
    }
  });

  it('rejects foreign signatures, including a PNG header padded into a complete fixmap', () => {
    const headers = [
      [0x89, 80, 78, 71, 13, 10, 26, 10, ...Array(11).fill(0)],
      [...new TextEncoder().encode('SQLite format 3\0')],
      [0, 97, 115, 109], [37, 80, 68, 70, 45], [80, 75, 3, 4], [127, 69, 76, 70],
    ];
    for (const header of headers) expect(format.detect(Uint8Array.from(header), 'other.bin')).toBe(false);
  });
});

describe('MessagePack value tree', () => {
  it('preserves key/value order, scalar values, and inclusive offsets', () => {
    const parsed = format.parse(station.build());
    expect(parsed.diagnostics).toEqual([]);
    const root = parsed.regions[0];
    expect([root.start, root.end, root.summary]).toEqual([0, 25, '3 pairs']);
    expect(root.children!.map(r => [r.start, r.end, r.summary])).toEqual([
      [1, 3, '"id"'], [4, 7, '"W07"'], [8, 12, '"temp"'], [13, 16, '3 items'],
      [17, 20, '"sig"'], [21, 25, '3 B · D4 00 FF'],
    ]);
    expect(root.children![3].children!.map(r => [r.start, r.end, r.summary])).toEqual([
      [14, 14, '-3'], [15, 15, '0'], [16, 16, '7'],
    ]);
    expect(root.children![5].fields).toContainEqual({ key: 'Value', value: '3 B · D4 00 FF', offset: 23, length: 3 });
  });

  it('pinpoints the oversized length prefix and decodes the adjoining extension', () => {
    const parsed = format.parse(capture.build());
    expect(parsed.diagnostics).toMatchObject([{ code: 'WIDE_LENGTH', start: 5, end: 9 }]);
    expect(parsed.regions[0].children![0].fields).toContainEqual({
      key: 'Extension type', value: '3', offset: 2, length: 1,
    });
  });

  it.each([
    [[0xcf, ...Array(8).fill(255)], '18446744073709551615'],
    [[0xd3, 128, ...Array(7).fill(0)], '-9223372036854775808'],
    [[0xca, 0x3f, 0xc0, 0, 0], '1.5'],
    [[0xd9, 2, 0xc3, 0xa9], '"é"'],
    [[0xc7, 1, 0xfe, 0xab], 'type -2 · 1 B · AB'],
    [[0xdd, 0, 0, 0, 1, 0xc2], '1 item'],
    [[0xde, 0, 1, 0xc0, 0xc3], '1 pair'],
  ] as const)('decodes %j from a view with a nonzero offset', (encoded, summary) => {
    const bytes = Uint8Array.of(99, ...encoded, 99).subarray(1, -1);
    const parsed = format.parse(bytes);
    expect(parsed.regions[0].summary).toBe(summary);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('returns bounded regions and diagnostics for every prefix of both specimens', () => {
    for (const fixture of format.samples) {
      const bytes = fixture.build();
      for (let n = 0; n <= bytes.length; n++) {
        const parsed = format.parse(bytes.subarray(0, n));
        if (n < bytes.length) expect(parsed.diagnostics.some(d => d.severity === 'error')).toBe(true);
        for (const r of flattenRegions(parsed.regions)) {
          expect(r.start).toBeGreaterThanOrEqual(0);
          expect(r.end).toBeGreaterThanOrEqual(r.start);
          expect(r.end).toBeLessThan(n);
        }
      }
    }
  });

  it('bounds hostile counts and nesting, and preserves trailing bytes', () => {
    expect(format.parse(Uint8Array.of(0xdf, 255, 255, 255, 255)).diagnostics[0].code).toBe('MISSING_MEMBER');
    expect(format.parse(new Uint8Array(5000).fill(0x91)).diagnostics[0].code).toBe('INSPECTION_LIMIT');
    expect(format.parse(Uint8Array.of(0x81, 1, 0xc1)).diagnostics[0]).toMatchObject({
      code: 'RESERVED_TAG', start: 2, end: 2,
    });
    expect(format.parse(Uint8Array.of(0x91, 1, 2)).diagnostics[0]).toMatchObject({
      code: 'TRAILING_BYTES', start: 2, end: 2,
    });
  });

  it('reveals the enclosing array and selected integer for an external byte selection', () => {
    const bytes = station.build();
    const onSelect = vi.fn();
    const lens = render(createElement(format.Lens, {
      bytes, parsed: format.parse(bytes),
      selection: { regionId: null, activeBytes: [14], hoverByte: null },
      onSelect,
    }));
    expect(lens.getByRole('button', { pressed: true }).textContent).toContain('Item 0');
    expect(lens.getByText('0x000E–0x000E')).toBeTruthy();
    fireEvent.click(lens.getByRole('button', { name: /Item 2/ }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'msgpack-16', activeBytes: [16] });
  });
});
