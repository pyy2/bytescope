import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import { BLOCK_SIZE, CARD_SIZE, parseFits, readPixel } from '../parser';
import type { FitsData } from '../parser';

const [exposure, interrupted] = format.samples;
const encoder = new TextEncoder();

function replaceCard(bytes: Uint8Array, index: number, text: string) {
  bytes.set(encoder.encode(text.padEnd(CARD_SIZE)), CARD_SIZE * index);
}

function contents(bytes: Uint8Array) {
  return parseFits(bytes).data as FitsData;
}

afterEach(cleanup);

describe('NASA FITS Data', () => {
  it('recognizes the exact primary magic independently of the extension', () => {
    const bytes = exposure.build();
    expect(format.extensions).toEqual(['fits', 'fit', 'fts']);
    expect(format.detect(bytes, 'observation.bin')).toBe(true);
    for (const prefix of ['', 'SIMPLE = ', 'SIMPLE  ', 'simple  =', 'XTENSION=', '%PDF-', 'SQLite format 3']) {
      expect(format.detect(encoder.encode(prefix), 'observation.fits')).toBe(false);
    }
  });

  it('locates cards, END fill, big-endian detector counts and data fill', () => {
    const bytes = exposure.build();
    const parsed = format.parse(bytes);
    const { cards, array } = parsed.data as FitsData;
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['cards', 0, 879], ['header-pad', 880, 2879],
      ['array', 2880, 3263], ['data-pad', 3264, 5759],
    ]);
    expect(parsed.bloat.reduce((sum, part) => sum + part.bytes, 0)).toBe(5760);
    expect(cards[1]).toMatchObject({ keyword: 'BITPIX', value: '16', start: 80, end: 159 });
    expect(parsed.regions[0].children?.[1].fields).toContainEqual({
      key: 'Value', value: '16', offset: 108, length: 2,
    });
    expect(cards[9].comment).toContain('Synthetic');
    expect(cards[10]).toMatchObject({ keyword: 'END', start: 800, end: 879 });
    expect(array).toEqual({ start: 2880, bitpix: 16, axes: [16, 12], declaredBytes: 384, availablePixels: 192 });
    expect(readPixel(new DataView(bytes.buffer), array!, 0)).toBe(100);
    expect(readPixel(new DataView(bytes.buffer), array!, 191)).toBe(115);
  });

  it('reports dirty padding at its first bad byte and counts only complete truncated pixels', () => {
    const bytes = interrupted.build();
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({ code: 'BAD_PADDING', start: 880, end: 880 }),
      expect.objectContaining({ code: 'SHORT_ARRAY', start: 2880, end: 3114 }),
    ]);
    expect((parsed.data as FitsData).array?.availablePixels).toBe(117);
    expect(parsed.regions.at(-1)).toMatchObject({ id: 'array', end: 3114 });
  });

  it('returns bounded regions and diagnostics for every prefix including the empty file', () => {
    const bytes = exposure.build();
    for (let n = 0; n <= bytes.length; n++) {
      const parsed = format.parse(bytes.subarray(0, n));
      const bounds = [...flattenRegions(parsed.regions), ...parsed.diagnostics];
      for (const { start, end } of bounds) {
        if (n === 0 && start === undefined && end === undefined) continue;
        if (start === undefined || end === undefined || start < 0 || start > end || end >= n) {
          throw new Error(`Invalid range ${start}..${end} at length ${n}`);
        }
      }
      if (n < bytes.length && !parsed.diagnostics.length) throw new Error(`Undiagnosed truncation at ${n}`);
    }
  });

  it('handles a second header block, a quoted slash, and subsequent records', () => {
    const original = exposure.build();
    const bytes = new Uint8Array(4 * BLOCK_SIZE);
    bytes.fill(0x20, 0, 2 * BLOCK_SIZE);
    bytes.set(original.subarray(0, 800));
    replaceCard(bytes, 5, "OBJECT  = 'A''s/B' / object name");
    replaceCard(bytes, 35, 'COMMENT  the next card begins a new block');
    replaceCard(bytes, 36, 'END');
    bytes.set(original.subarray(BLOCK_SIZE), 2 * BLOCK_SIZE);
    replaceCard(bytes, 108, "XTENSION= 'IMAGE   '");
    const parsed = parseFits(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const { cards, array } = parsed.data as FitsData;
    expect(cards[5]).toMatchObject({ value: "'A''s/B'", comment: 'object name' });
    expect(cards[36].start).toBe(2880);
    expect(array?.start).toBe(5760);
    expect(parsed.regions.at(-1)).toMatchObject({ id: 'remainder', start: 8640 });
  });

  it('supports header-only primary HDUs and an END flush with a block boundary', () => {
    const bytes = exposure.build().subarray(0, BLOCK_SIZE);
    replaceCard(bytes, 2, 'NAXIS   =                    0');
    bytes.fill(0x20, 240);
    replaceCard(bytes, 35, 'END');
    expect(parseFits(bytes).diagnostics).toEqual([]);
    expect(contents(bytes).array?.declaredBytes).toBe(0);
    expect(parseFits(bytes).regions).toHaveLength(1);
  });

  it.each([
    [1, 'BITPIX  = 24', 'INVALID_BITPIX'],
    [2, 'NAXIS   = 1000', 'INVALID_NAXIS'],
    [3, 'NAXIS1  = -4', 'INVALID_AXIS'],
    [3, 'NAXIS1  = 4.5', 'INVALID_INTEGER'],
    [3, 'NAXIS1  = 9007199254740990', 'ARRAY_TOO_LARGE'],
    [3, 'COMMENT axis missing', 'MISSING_KEY'],
    [6, 'BITPIX  = 32', 'DUPLICATE_KEY'],
  ] as const)('diagnoses invalid layout card %s (%s)', (i, card, code) => {
    const bytes = exposure.build();
    replaceCard(bytes, i, card);
    expect(parseFits(bytes).diagnostics.map(d => d.code)).toContain(code);
    expect(contents(bytes).array).toBeUndefined();
  });

  it.each([
    [8, [255], 255],
    [16, [255, 254], -2],
    [32, [255, 255, 255, 253], -3],
    [64, [32, 0, 0, 0, 0, 0, 0, 1], 2305843009213693953n],
    [-32, [63, 192, 0, 0], 1.5],
    [-64, [192, 2, 0, 0, 0, 0, 0, 0], -2.25],
  ] as const)('decodes BITPIX %i in a nonzero-offset view', (bitpix, encoded, expected) => {
    const storage = new Uint8Array(6000);
    const bytes = storage.subarray(3, 5763);
    bytes.set(exposure.build());
    replaceCard(bytes, 1, `BITPIX  = ${bitpix}`);
    bytes.set(encoded, BLOCK_SIZE);
    const array = contents(bytes).array!;
    expect(readPixel(new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), array, 0)).toBe(expected);
  });

  it('links pixel and header controls to the hex selection in both directions', () => {
    const bytes = exposure.build();
    const parsed = parseFits(bytes);
    const onSelect = vi.fn();
    const lens = (offset: number) => createElement(format.Lens, {
      bytes, parsed, onSelect, selection: { activeBytes: [offset], regionId: null, hoverByte: null },
    });
    const ui = render(lens(2881));
    const pixel = ui.getByRole('button', { name: 'Pixel (1, 1) = 100' });
    expect(pixel.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pixel);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'array', activeBytes: [2880, 2881] });
    ui.rerender(lens(109));
    const bitpix = ui.getByRole('button', { name: 'BITPIX' });
    expect(bitpix.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(bitpix);
    expect(onSelect).toHaveBeenLastCalledWith({
      regionId: 'card-80', activeBytes: Array.from({ length: 80 }, (_, i) => 80 + i),
    });
  });
});
