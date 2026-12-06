import { createElement } from 'react';
import { fireEvent, render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';

const [healthy, damaged] = format.samples;

describe('Apache Parquet', () => {
  it('requires both PAR1 signatures independently of extension', () => {
    const bytes = healthy.build();
    expect(format.detect(bytes, 'renamed.bin')).toBe(true);
    for (const index of [0, 3, bytes.length - 4, bytes.length - 1]) {
      const corrupt = bytes.slice();
      corrupt[index] ^= 1;
      expect(format.detect(corrupt, 'stations.parquet')).toBe(false);
    }
    expect(format.detect(bytes.subarray(0, 4))).toBe(false);
    expect(format.detect(new Uint8Array([0x50, 0x4b, 3, 4]), 'fake.parquet')).toBe(false);
  });

  it('locates writer-produced groups, chunks and serialized page spans in a buffer view', () => {
    const storage = new Uint8Array(600);
    storage.set(healthy.build(), 17);
    const parsed = format.parse(storage.subarray(17, 543));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.summary).toContain('4 rows in 2 row groups');
    const all = flattenRegions(parsed.regions);
    const get = (id: string) => all.find(r => r.id === id)!;
    for (const [id, start, end] of [
      ['header', 0, 3], ['rg-0-col-0', 4, 55], ['page-4', 4, 27], ['page-28', 28, 55],
      ['rg-0-col-1', 56, 88], ['rg-1-col-0', 89, 140], ['rg-1-col-1', 141, 173],
      ['footer', 174, 517], ['length', 518, 521], ['tail', 522, 525],
    ] as const) {
      expect(get(id)).toMatchObject({ start, end });
    }
    expect(get('length').fields?.[0]).toMatchObject({ value: '344', offset: 518, length: 4 });
    expect(get('rg-1').summary).toBe('2 rows · 2 columns');
    expect(get('rg-0-col-0')).toMatchObject({ name: 'station', summary: '2 values · Uncompressed' });
    expect(get('page-4')).toMatchObject({ name: 'Dictionary page',
      fields: expect.arrayContaining([{ key: 'Compressed body', value: '10', offset: 9, length: 1 }]) });
    expect(parsed.bloat.map(s => [s.label, s.bytes])).toEqual([
      ['Framing', 12], ['File metadata', 344], ['Dictionary page', 48], ['Data page', 122],
    ]);
  });

  it('syncs page clicks and external byte selections across row groups', () => {
    const bytes = healthy.build();
    const props = {
      bytes, parsed: format.parse(bytes), onSelect: vi.fn(),
      selection: { regionId: null, activeBytes: [] as number[], hoverByte: null },
    };
    const view = render(createElement(format.Lens, props));
    try {
      const lens = within(view.container);
      fireEvent.click(lens.getByRole('button', { name: 'Dictionary page 24 B' }));
      expect(props.onSelect).toHaveBeenLastCalledWith({ regionId: 'page-4', activeBytes: [4] });
      view.rerender(createElement(format.Lens, {
        ...props, selection: { ...props.selection, activeBytes: [100] },
      }));
      expect((lens.getByRole('combobox') as HTMLSelectElement).value).toBe('rg-1');
      expect(lens.getByRole('button', { name: 'Dictionary page 24 B' }).getAttribute('aria-pressed')).toBe('true');
    } finally {
      view.unmount();
    }
  });

  it('isolates an oversized dictionary body and continues at the next chunk', () => {
    const parsed = format.parse(damaged.build());
    expect(parsed.diagnostics).toMatchObject([{ code: 'PAGE_HEADER', start: 9, end: 9 }]);
    expect(flattenRegions(parsed.regions)).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'Unresolved chunk bytes', start: 4, end: 55 }),
      expect.objectContaining({ name: 'Dictionary page', start: 89, end: 112 }),
    ]));
  });

  it('bounds all regions and accounts for every byte of every fixture prefix', () => {
    for (const fixture of format.samples) {
      const bytes = fixture.build();
      for (let length = 0; length <= bytes.length; length++) {
        const parsed = format.parse(bytes.subarray(0, length));
        const valid = flattenRegions(parsed.regions).every(r => 0 <= r.start && r.start <= r.end && r.end < length);
        expect(valid).toBe(true);
        expect(parsed.bloat.reduce((n, slice) => n + slice.bytes, 0)).toBe(length);
        if (length < bytes.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });

  it('reports malformed compact footer fields and oversized unsigned footer lengths', () => {
    const bytes = healthy.build();
    bytes[174] = 0xff;
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'FOOTER_METADATA' });
    bytes.fill(255, 518, 522);
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'FOOTER_LENGTH', start: 518, end: 521 });
  });
});
