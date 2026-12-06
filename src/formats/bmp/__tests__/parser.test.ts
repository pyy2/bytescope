// @vitest-environment jsdom
import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { pixelOffset, type PixelLayout } from '../parser';

const [clean, forensic] = format.samples;

describe('BMP Bitmap', () => {
  it('requires the two signature bytes, regardless of extension', () => {
    expect(format.detect(clean.build(), 'image.bin')).toBe(true);
    expect(format.detect(Uint8Array.of(0x42, 0x4d))).toBe(true);
    for (const prefix of [[], [0x42], [0x4d, 0x42], [0x89, 0x50, 0x4e, 0x47]]) {
      expect(format.detect(Uint8Array.from(prefix), 'image.bmp')).toBe(false);
    }
  });

  it('decodes header fields and inclusive ranges from an unaligned input view', () => {
    const backing = new Uint8Array(542);
    backing.set(clean.build(), 5);
    const bytes = backing.subarray(5, 539);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['file', 0, 13], ['dib', 14, 53], ['pixels', 54, 533],
    ]);
    expect(parsed.regions.slice(0, 2).flatMap(r => r.fields?.map(f => [f.value, f.offset, f.length]))).toEqual([
      ['BM', 0, 2], ['534', 2, 4], ['0', 6, 2], ['0', 8, 2], ['54', 10, 4],
      ['40', 14, 4], ['15', 18, 4], ['10', 22, 4], ['1', 26, 2], ['24', 28, 2],
      ['0', 30, 4], ['480', 34, 4], ['2835', 38, 4], ['2835', 42, 4], ['0', 46, 4], ['0', 50, 4],
    ]);
    const layout = parsed.data as PixelLayout;
    expect(layout.stride).toBe(48);
    expect(pixelOffset(layout, 0, 0)).toBe(486);
    expect(Array.from(bytes.subarray(486, 489))).toEqual([0xb8, 0x8b, 0x64]);
    expect(pixelOffset(layout, 14, 9)).toBe(96);
  });

  it('locates the log appended beyond the declared end', () => {
    const bytes = forensic.build();
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'FILE_SIZE_MISMATCH', start: 2, end: 5 }),
      expect.objectContaining({ code: 'APPENDED_DATA', start: 534, end: bytes.length - 1 }),
    ]));
    expect(parsed.regions.at(-1)).toMatchObject({ id: 'tail', start: 534, end: bytes.length - 1 });
  });

  it('returns bounded regions and diagnostics for every incomplete prefix', () => {
    const bytes = clean.build();
    for (let n = 0; n < bytes.length; n++) {
      const parsed = format.parse(bytes.subarray(0, n));
      expect(parsed.diagnostics.length).toBeGreaterThan(0);
      for (const { start, end } of [...parsed.regions, ...parsed.diagnostics]) {
        if (!n) {
          expect(start).toBeUndefined();
          expect(end).toBeUndefined();
        } else {
          expect(start).toBeGreaterThanOrEqual(0);
          expect(end).toBeGreaterThanOrEqual(start!);
          expect(end).toBeLessThan(n);
        }
      }
    }
  });

  it('rejects overlapping pointers and bounds work for extreme dimensions', () => {
    const bytes = clean.build();
    const view = new DataView(bytes.buffer);
    view.setUint32(10, 53, true);
    expect(format.parse(bytes).diagnostics[0].code).toBe('INVALID_PIXEL_OFFSET');
    view.setUint32(10, 54, true);
    view.setInt32(18, 0x7fffffff, true);
    view.setInt32(22, -0x80000000, true);
    const parsed = format.parse(bytes);
    expect(parsed.regions.at(-1)?.end).toBe(533);
    expect(parsed.diagnostics.some(d => d.code === 'SHORT_PIXELS')).toBe(true);
  });

  it('checks indexed pixel pointers against the declared palette', () => {
    const bytes = clean.build();
    const view = new DataView(bytes.buffer);
    view.setUint16(28, 4, true);
    view.setUint32(46, 3, true);
    view.setUint32(34, 0, true);
    expect(format.parse(bytes).diagnostics.some(d => d.code === 'METADATA_OVERLAP')).toBe(true);
    view.setUint32(10, 66, true);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[2]).toMatchObject({ id: 'palette', start: 54, end: 65 });
    expect(parsed.regions[3]).toMatchObject({ id: 'pixels', start: 66, end: 145 });
  });

  it('maps top-down 32-bit pixels through a noncanonical offset', () => {
    const bytes = clean.build();
    const view = new DataView(bytes.buffer);
    view.setUint32(10, 70, true);
    view.setInt32(22, -2, true);
    view.setUint16(28, 32, true);
    view.setUint32(34, 0, true);
    const parsed = format.parse(bytes);
    expect(parsed.regions[2]).toMatchObject({ start: 54, end: 69 });
    expect(pixelOffset(parsed.data as PixelLayout, 2, 1)).toBe(138);
  });

  it('selects a pixel’s BGR bytes and follows a hex selection back to a pixel', () => {
    const bytes = clean.build();
    const props = {
      bytes, parsed: format.parse(bytes), onSelect: vi.fn(),
      selection: { regionId: null, activeBytes: [], hoverByte: null },
    };
    const lens = render(createElement(format.Lens, props));
    const sky = lens.getByRole('button', { name: /^Pixel \(0, 0\)/ });
    fireEvent.click(sky);
    expect(props.onSelect).toHaveBeenCalledWith({ regionId: 'pixels', activeBytes: [486, 487, 488] });
    lens.rerender(createElement(format.Lens, {
      ...props, selection: { regionId: 'pixels', activeBytes: [487], hoverByte: null },
    }));
    expect(sky.getAttribute('aria-pressed')).toBe('true');
    lens.unmount();
  });
});
