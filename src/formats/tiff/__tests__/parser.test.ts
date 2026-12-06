import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import type { TiffData } from '../parser';

const [clean, damaged] = format.samples;

describe('classic TIFF', () => {
  it('requires one of the two endian-specific magic sequences', () => {
    for (const sample of format.samples) {
      expect(format.detect(sample.build().subarray(0, 4), 'scan.bin')).toBe(true);
    }
    for (const signature of [[], [73, 73, 42], [73, 73, 0, 42], [77, 77, 0, 43], [137, 80, 78, 71]]) {
      expect(format.detect(Uint8Array.from(signature), 'scan.tiff')).toBe(false);
    }
  });

  it('reads inline fields, external arrays, EXIF and strips relative to a sliced input', () => {
    const padded = new Uint8Array(260);
    padded.set(clean.build(), 7);
    const parsed = format.parse(padded.subarray(7, 255));
    const data = parsed.data as TiffData;
    expect(parsed.diagnostics).toEqual([]);
    expect(data.order).toBe('II');
    expect(data.directories.map(d => [d.region.start, d.region.end])).toEqual([[8, 169], [170, 187]]);
    const [page, exif] = data.directories;
    expect(page.tags[0]).toMatchObject({
      code: 256, type: 3, count: 1, preview: '4', valueAt: 18, entry: { start: 10, end: 21 },
    });
    expect(page.tags[5]).toMatchObject({ preview: '232, 240', storage: { start: 224, end: 231 } });
    expect(page.tags[8]).toMatchObject({ preview: '8, 8', valueAt: 114 });
    expect(page.tags[9].preview).toBe('72/1');
    expect(exif.tags[0]).toMatchObject({ preview: '2024:03:16 12:30:00', storage: { start: 188, end: 207 } });
    expect(data.links.map(link => [link.at, link.target])).toEqual([[4, 8], [162, 170], [184, 0], [166, 0]]);
    expect(page.strips.map(strip => [strip.start, strip.end])).toEqual([[232, 239], [240, 247]]);
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(248);
  });

  it('pinpoints the corrupt MM strip and circular next pointer', () => {
    const parsed = format.parse(damaged.build());
    const data = parsed.data as TiffData;
    expect(data.order).toBe('MM');
    expect(data.directories[0].tags[0].preview).toBe('4');
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({ code: 'STRIP_OFFSET', start: 228, end: 231 }),
      expect.objectContaining({ code: 'IFD_CYCLE', start: 166, end: 169 }),
    ]);
  });

  it('follows a second page and allows shared EXIF directories', () => {
    const bytes = new Uint8Array(410);
    bytes.set(clean.build());
    bytes.set(bytes.subarray(8, 170), 248);
    new DataView(bytes.buffer).setUint32(166, 248, true);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect((parsed.data as TiffData).directories.map(d => d.region.start)).toEqual([8, 170, 248]);
  });

  it('bounds all regions and diagnostics for every prefix of either specimen', () => {
    for (const sample of format.samples) {
      const bytes = sample.build();
      for (let length = 0; length <= bytes.length; length++) {
        const parsed = format.parse(bytes.subarray(0, length));
        expect(parsed.formatId).toBe('tiff');
        if (length < bytes.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
        for (const range of [...flattenRegions(parsed.regions), ...parsed.diagnostics]) {
          if (!length && range.start === undefined) continue;
          expect(range.start! >= 0 && range.start! <= range.end! && range.end! < length).toBe(true);
        }
      }
    }
  });

  it('rejects an oversized value array before reading it', () => {
    const bytes = clean.build();
    new DataView(bytes.buffer).setUint32(74, 0xffffffff, true);
    expect(format.parse(bytes).diagnostics).toContainEqual(
      expect.objectContaining({ code: 'VALUE_RANGE', start: 78, end: 81 }),
    );
  });
});

it('links a graph target to its directory and an external value back to its bytes', () => {
  const bytes = clean.build();
  const parsed = format.parse(bytes);
  const onSelect = vi.fn();
  const props = { bytes, parsed, onSelect, selection: { regionId: null, activeBytes: [], hoverByte: null } };
  const lens = render(createElement(format.Lens, props));
  try {
    fireEvent.click(lens.getByRole('button', { name: '0x00AA' }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'ifd-170', activeBytes: [170] });
    lens.rerender(createElement(format.Lens, {
      ...props,
      selection: { regionId: 'ifd-170', activeBytes: [170], hoverByte: null },
    }));
    fireEvent.click(lens.getByRole('button', { name: '2024:03:16 12:30:00' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'ifd-170-tag-172-value', activeBytes: [188] });
  } finally {
    lens.unmount();
  }
});
