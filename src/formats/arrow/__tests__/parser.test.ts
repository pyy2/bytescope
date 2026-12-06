import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ArrowLens } from '../Lens';
import { format } from '../index';
import { parseArrow, type ArrowMessage } from '../parser';
import { arrowSamples } from '../sample';

describe('Arrow IPC file inspection', () => {
  const canonical = arrowSamples[0].build();

  it('recognizes ARROW1 independently of the filename', () => {
    expect(format.detect(canonical, 'unlabelled.bin')).toBe(true);
    for (const extension of format.extensions) {
      expect(format.detect(Uint8Array.of(0x50, 0x4b, 3, 4), 'other.' + extension)).toBe(false);
    }
    expect(format.detect(canonical.subarray(0, 5))).toBe(false);
    expect(format.detect(canonical.subarray(8))).toBe(false);
  });

  it('decodes the schema, batch and footer at their on-disk offsets', () => {
    const padded = new Uint8Array(canonical.length + 9);
    padded.set(canonical, 9);
    const parsed = parseArrow(padded.subarray(9));
    expect(parsed.diagnostics).toEqual([]);
    const { regions } = parsed;
    expect(regions.filter(r => r.name === 'Continuation').map(r => [r.start, r.end]))
      .toEqual([[8, 11], [192, 195], [448, 451]]);
    expect(regions.find(r => r.name === 'Schema')).toMatchObject({
      start: 16, end: 191, fields: [
        { key: 'height_m', value: 'Int16', offset: 139 },
        { key: 'species', value: 'Utf8', offset: 79 },
      ],
    });
    expect(regions.find(r => r.name === 'RecordBatch')).toMatchObject({
      start: 200, end: 399, fields: [{ key: 'Rows', value: '3' }, { key: 'Buffers', value: '5' }],
    });
    const { messages } = parsed.data as { messages: ArrowMessage[] };
    expect(messages[1].buffers.map(b => [b.offset, b.size]))
      .toEqual([[0, 1], [8, 6], [16, 0], [16, 16], [32, 9]]);
    expect(regions.filter(r => r.category === 'payload').map(r => [r.start, r.end]))
      .toEqual([[400, 400], [408, 413], [416, 431], [432, 440]]);
    expect(regions.find(r => r.name === 'Footer')).toMatchObject({ start: 456, end: 671 });
    expect(regions.at(-1)).toMatchObject({ name: 'Closing ARROW1', start: 676, end: 681 });
    expect(regions.reduce((sum, r) => sum + r.end - r.start + 1, 0)).toBe(canonical.length);
  });

  it('locates the damaged buffer descriptor and shows its actual payload position', () => {
    const parsed = parseArrow(arrowSamples[1].build());
    expect(parsed.diagnostics).toEqual([expect.objectContaining({
      code: 'BUFFER_ALIGNMENT', start: 296, end: 303,
    })]);
    expect(parsed.regions.find(r => r.name === 'Buffer 1')).toMatchObject({ start: 409, end: 414 });
  });

  it('reads columns from a footer-only schema', () => {
    const schemaFrameLength = 184;
    const bytes = new Uint8Array(canonical.length - schemaFrameLength);
    bytes.set(canonical.subarray(0, 8));
    bytes.set(canonical.subarray(192), 8);
    new DataView(bytes.buffer).setBigInt64(496 - schemaFrameLength, 8n, true);
    const parsed = parseArrow(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data).toMatchObject({
      schemaRegionId: 'arrow-272',
      columns: [{ key: 'height_m', value: 'Int16' }, { key: 'species', value: 'Utf8' }],
    });
  });

  it('links buffer controls to payload bytes and omitted buffers to their descriptors', () => {
    const onSelect = vi.fn();
    const props = {
      bytes: canonical, parsed: parseArrow(canonical), onSelect,
      selection: { regionId: null, activeBytes: [411], hoverByte: null },
    };
    const lens = render(createElement(ArrowLens, props));
    expect(lens.getByRole('button', { name: /Buffer 1 / }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lens.getByRole('button', { name: /Buffer 2 / }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'arrow-200', activeBytes: [312] });
    fireEvent.click(lens.getByRole('button', { name: /Buffer 4 / }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'arrow-432', activeBytes: [432] });
    lens.unmount();
  });

  it('bounds every exposed range for each truncated prefix', () => {
    for (let n = 0; n < canonical.length; n++) {
      const result = parseArrow(canonical.subarray(0, n));
      expect(result.diagnostics.length).toBeGreaterThan(0);
      expect(result.regions.every(r => 0 <= r.start && r.start <= r.end && r.end < n)).toBe(true);
    }
  });

  it.each([12, 16, 32, 60, 196, 232, 276, 352, 456, 496, 672])(
    'reports corrupt lengths, pointers and footer entries at %i', at => {
      const bytes = canonical.slice();
      bytes.fill(0xff, at, at + 4);
      expect(parseArrow(bytes).diagnostics.length).toBeGreaterThan(0);
    },
  );
});
