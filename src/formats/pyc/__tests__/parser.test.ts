import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';

const [canonical, forensic] = format.samples;

describe('Python bytecode', () => {
  it('matches the complete known magic independently of the filename', () => {
    expect(format.detect(canonical.build(), 'unknown')).toBe(true);
    expect(format.detect(forensic.build(), 'module.pyc')).toBe(true);
    for (const signature of [
      [], [0x61, 13, 13], [0x61, 13, 10, 13], [0xff, 0xff, 13, 10],
      [0x89, 0x50, 0x4e, 0x47], [0, 97, 115, 109],
    ]) {
      expect(format.detect(Uint8Array.from(signature), 'module.pyc')).toBe(false);
    }
  });

  it('decodes the timestamp and nested function from a nonzero-offset view', () => {
    const buffer = new Uint8Array(220);
    buffer.set(canonical.build(), 5);
    const parsed = format.parse(buffer.subarray(5, 213));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.start, r.end, r.summary])).toEqual([
      [0, 3, 'CPython 3.9 · 3425'],
      [4, 7, '0x00000000 · Timestamp'],
      [8, 11, '1700000000 · 2023-11-14T22:13:20.000Z'],
      [12, 15, '40 B'],
      [16, 207, 'Code object · <module>'],
    ]);
    const fields = flattenRegions(parsed.regions);
    expect(fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'co_stacksize', start: 33, end: 36, summary: '2' }),
      expect.objectContaining({ name: 'co_code', start: 41, end: 57 }),
      expect.objectContaining({ start: 60, summary: 'Code object · double' }),
      expect.objectContaining({ name: 'co_filename', summary: 'scale.py' }),
    ]));
  });

  it('separates the checked hash and the exact overlay after the 3.14 module', () => {
    const bytes = forensic.build();
    const parsed = format.parse(bytes);
    expect(parsed.regions[2]).toMatchObject({ start: 8, end: 15, summary: 'F173673EBA843428' });
    expect(parsed.regions[3]).toMatchObject({ end: 126, summary: 'Code object · <module>' });
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({ code: 'TRAILING_BYTES', start: 127, end: 253 }),
    ]);
    bytes[4] = 1;
    expect(format.parse(bytes).summary).toContain('Unchecked hash');
    bytes[5] = 1;
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'RESERVED_FLAGS', start: 4, end: 7 });
  });

  it.each(format.samples)('returns bounded regions and diagnostics for every prefix of $name', sample => {
    const bytes = sample.build();
    for (let size = 0; size <= bytes.length; size++) {
      const parsed = format.parse(bytes.subarray(0, size));
      if (size < (sample === canonical ? 208 : 127)) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      for (const span of [...flattenRegions(parsed.regions), ...parsed.diagnostics]) {
        if (size === 0) {
          expect(span.start).toBeUndefined();
        } else {
          expect(span.start! >= 0 && span.start! <= span.end! && span.end! < size).toBe(true);
        }
      }
    }
  });

  it('locates malformed marshal tags, lengths and references', () => {
    for (const [offset, byte, code] of [
      [16, 78, 'EXPECTED_CODE'], [41, 0xff, 'MARSHAL_TAG'],
      [45, 0x80, 'BAD_LENGTH'], [120, 0xff, 'BAD_REFERENCE'],
    ] as const) {
      const bytes = canonical.build();
      bytes[offset] = byte;
      expect(format.parse(bytes).diagnostics[0]?.code).toBe(code);
    }
  });
});

it('opens the externally selected code object and sends header-byte clicks to the hex view', () => {
  const bytes = canonical.build();
  const parsed = format.parse(bytes);
  const onSelect = vi.fn();
  const element = render(createElement(format.Lens, {
    bytes, parsed, onSelect,
    selection: { regionId: 'pyc-60', activeBytes: [60], hoverByte: null },
  }));
  try {
    expect(element.getByRole('navigation').textContent).toContain('co_consts');
    expect(element.getByRole('button', { name: /co_argcount/ }).textContent).toContain('1');
    fireEvent.click(element.getByRole('button', { name: /Source mtime, byte 10,/ }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'pyc-8', activeBytes: [10] });
  } finally {
    element.unmount();
  }
});
