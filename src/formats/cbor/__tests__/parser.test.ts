import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';

const [clean, padded] = format.samples;
const bytes = (...values: number[]) => Uint8Array.from(values);

describe('CBOR detection', () => {
  it('requires complete framing and stronger evidence without the extension', () => {
    expect(format.detect(clean.build())).toBe(true);
    expect(format.detect(padded.build(), 'data.bin')).toBe(true);
    expect(format.detect(bytes(0xf6), 'value.CBOR')).toBe(true);
    expect(format.detect(bytes(0xf6))).toBe(false);
    expect(format.detect(bytes(0xa1, 1), 'record.cbor')).toBe(false);
    expect(format.detect(bytes(0x81, 1, 2))).toBe(false);
    expect(format.detect(bytes(), 'empty.cbor')).toBe(false);
  });

  it('declines other file signatures', () => {
    for (const header of [
      [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10],
      [...new TextEncoder().encode('SQLite format 3\0')],
      [0, 0x61, 0x73, 0x6d], [0x25, 0x50, 0x44, 0x46, 0x2d],
      [0x50, 0x4b, 3, 4], [0x7f, 0x45, 0x4c, 0x46],
    ]) expect(format.detect(bytes(...header), 'unknown.bin')).toBe(false);
  });
});

describe('CBOR byte tree', () => {
  it('decodes exact ranges, bit fields and semantic values from the meter record', () => {
    const parsed = format.parse(clean.build());
    expect(parsed.diagnostics).toEqual([]);
    const nodes = flattenRegions(parsed.regions);
    expect(nodes.map(n => [n.start, n.end])).toEqual([
      [0, 27], [3, 27], [4, 4], [5, 10], [6, 10], [11, 11], [12, 22],
      [13, 22], [23, 23], [24, 27], [25, 25], [26, 26], [27, 27],
    ]);
    expect(nodes[0].fields).toEqual(expect.arrayContaining([
      { key: 'Major type', value: '6 (Semantic tag)', offset: 0, length: 1 },
      { key: 'Additional information', value: '25', offset: 0, length: 1 },
      { key: 'Argument bits', value: '0xd9f7', offset: 1, length: 2 },
    ]));
    expect(nodes[3].summary).toContain('2024-01-01T00:00:00.000Z');
    expect(nodes[4].summary).toBe('1704067200');
    expect(nodes[6].summary).toContain('18446744073709551616');
    expect(nodes.slice(-3).map(n => n.summary)).toEqual(['20', '21', '22']);
  });

  it('locates the padded integer and includes the map break in its parent', () => {
    const parsed = format.parse(padded.build());
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({ severity: 'warning', code: 'NON_PREFERRED_WIDTH', start: 9, end: 17 }),
    ]);
    expect(parsed.regions[0].end).toBe(18);
    expect(parsed.regions[0].children?.map(n => n.summary)).toEqual(['"reading"', '20']);
  });

  it.each([
    [[0x3b, 255, 255, 255, 255, 255, 255, 255, 255], '-18446744073709551616'],
    [[0xf9, 0x3e, 0], '1.5'],
    [[0xfa, 0x80, 0, 0, 0], '-0'],
    [[0xfb, 0x7f, 0xf0, 0, 0, 0, 0, 0, 0], 'Infinity'],
    [[0xf8, 32], 'simple(32)'],
    [[0xc3, 0x5f, 0x41, 1, 0x41, 2, 255], 'Tag 3 · Negative bignum · -259'],
    [[0xd2, 0x84, 0x40, 0xa0, 0xf6, 0x40], 'Tag 18 · COSE_Sign1'],
  ] as const)('reads %j from a nonzero view offset', (input, summary) => {
    const parsed = format.parse(bytes(99, ...input).subarray(1));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[0].summary).toBe(summary);
  });

  it.each([
    [[0x1c], 'RESERVED_AI'], [[0xff], 'INVALID_INDEFINITE'],
    [[0x7f, 0x41, 0, 255], 'INVALID_CHUNK'], [[0xbf, 0, 255], 'MISSING_VALUE'],
    [[0x82, 1, 255], 'INVALID_INDEFINITE'], [[0xf8, 31], 'INVALID_SIMPLE'],
    [[0x62, 0xc0, 0x80], 'INVALID_UTF8'], [[0x19, 1], 'SHORT_HEADER'],
    [[0x5b, 255, 255, 255, 255, 255, 255, 255, 255], 'SHORT_STRING'],
    [[0x81, 1, 2], 'TRAILING_BYTES'],
  ] as const)('diagnoses malformed framing in %j', (input, code) => {
    expect(format.parse(bytes(...input)).diagnostics[0].code).toBe(code);
  });

  it('bounds nesting and item counts', () => {
    for (const input of [new Uint8Array(256).fill(0x81), bytes(0x9f, ...new Uint8Array(9000), 255)]) {
      expect(format.parse(input).diagnostics[0].code).toBe('INSPECTION_LIMIT');
    }
  });

  it.each(format.samples)('keeps all regions within every prefix of $fileName', fixture => {
    const full = fixture.build();
    for (let n = 0; n <= full.length; n++) {
      const parsed = format.parse(full.subarray(0, n));
      if (n < full.length) expect(parsed.diagnostics.some(d => d.severity === 'error')).toBe(true);
      for (const region of flattenRegions(parsed.regions)) {
        expect(region.start).toBeGreaterThanOrEqual(0);
        expect(region.end).toBeGreaterThanOrEqual(region.start);
        expect(region.end).toBeLessThan(n);
      }
    }
  });
});

it('labels COSE envelope fields and flags a wrong envelope size', () => {
  const valid = format.parse(bytes(0xd2, 0x84, 0x40, 0xa0, 0xf6, 0x40));
  expect(valid.regions[0].children?.[0].children?.map(n => n.name)).toEqual([
    'Protected headers · Byte string', 'Unprotected headers · Map',
    'Payload · Simple / float', 'Signature · Byte string',
  ]);
  expect(format.parse(bytes(0xd2, 0x80)).diagnostics[0]).toMatchObject({
    code: 'COSE_SHAPE', start: 1, end: 1,
  });
});

it('links tree clicks to byte selection and reveals the item selected in hex', () => {
  const input = clean.build();
  const props = {
    bytes: input, parsed: format.parse(input), onSelect: vi.fn(),
    selection: { regionId: null, activeBytes: [], hoverByte: null },
  };
  const lens = render(createElement(format.Lens, props));
  fireEvent.click(lens.getByRole('button', { name: /Tagged value · Map/ }));
  expect(props.onSelect).toHaveBeenCalledWith({ regionId: 'cbor-3', activeBytes: [3] });
  lens.rerender(createElement(format.Lens, {
    ...props, selection: { regionId: 'cbor-6', activeBytes: [9], hoverByte: null },
  }));
  expect(lens.getByRole('img').getAttribute('aria-label')).toContain('major type 0, additional information 26');
  expect(lens.getByRole('button', { current: true }).textContent).toContain('1704067200');
  lens.unmount();
});
