import { createElement } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SelectionState } from '../../../core/types';
import { format } from '../index';
import type { ZstdData } from '../parser';

const [station, capture] = format.samples;
const magic = [0x28, 0xb5, 0x2f, 0xfd];

describe('Zstandard detection', () => {
  it('recognizes the standard magic and every skippable variant without a filename', () => {
    expect(format.detect(station.build())).toBe(true);
    for (let variant = 0; variant < 16; variant++) {
      expect(format.detect(Uint8Array.of(0x50 + variant, 0x2a, 0x4d, 0x18))).toBe(true);
    }
  });

  it('requires all four magic bytes even with a matching extension', () => {
    for (const bytes of [
      [], [0x28, 0xb5, 0x2f], [0xfd, 0x2f, 0xb5, 0x28],
      [0x60, 0x2a, 0x4d, 0x18], [0x4f, 0x2a, 0x4d, 0x18], [0x89, 0x50, 0x4e, 0x47],
    ]) {
      expect(format.detect(Uint8Array.from(bytes), 'data.zstd')).toBe(false);
    }
  });
});

describe('Zstandard framing', () => {
  it('maps the complete station log including its three block headers and checksum', () => {
    const parsed = format.parse(station.build());
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['Magic number', 0, 3],
      ['Frame header descriptor', 4, 4],
      ['Frame content size', 5, 5],
      ['Block 1 · Raw', 6, 8],
      ['Raw bytes', 9, 19],
      ['Block 2 · RLE', 20, 22],
      ['RLE symbol', 23, 23],
      ['Block 3 · Compressed', 24, 26],
      ['Compressed data', 27, 44],
      ['Content checksum', 45, 48],
    ]);
    const values = parsed.regions.map(r => r.fields?.map(f => f.value));
    expect(values[0]).toEqual(['0xFD2FB528']);
    expect(values[1]).toEqual(['1-byte field', 'Yes', '0', '0', 'Present', '0-byte field']);
    expect(values[2]).toEqual(['167 bytes']);
    expect(values[3]).toEqual(['11', 'Raw', 'No']);
    expect(values[5]).toEqual(['24', 'RLE', 'No']);
    expect(values[6]).toEqual(['0x2D repeated 24 times']);
    expect(values[7]).toEqual(['18', 'Compressed', 'Yes']);
    expect(values[9]).toEqual(['0x93FA61B4']);
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(49);
  });

  it('skips the acquisition tag and locates the incomplete raw block', () => {
    const parsed = format.parse(capture.build());
    expect((parsed.data as ZstdData).frames.map(f => [f.kind, f.start])).toEqual([
      ['Skippable', 0], ['Zstandard', 26],
    ]);
    expect(parsed.regions[0].fields?.[0]).toMatchObject({ key: 'Skippable variant 10' });
    expect(parsed.regions[2]).toMatchObject({ start: 8, end: 25, category: 'metadata' });
    expect(parsed.regions[5]).toMatchObject({
      start: 31, end: 31, summary: '2816-byte decoding window.',
    });
    expect(parsed.regions[5].fields?.map(f => f.value)).toEqual(['1', '3']);
    expect(parsed.diagnostics).toEqual([{
      severity: 'error', code: 'TRUNCATED_FIELD', start: 35, end: 39,
      message: 'Incomplete raw bytes field. Expected 12 bytes, found 5.',
    }]);
  });

  it('reads biased content sizes, dictionary IDs and RLE lengths from a subarray', () => {
    const storage = Uint8Array.of(0xaa, ...magic, 0x62, 0x34, 0x12, 4, 0, 0x23, 8, 0, 0xff, 0xaa);
    const input = storage.subarray(1, -1);
    expect(format.detect(input)).toBe(true);
    const parsed = format.parse(input);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[2]).toMatchObject({ start: 5, end: 6, summary: '4660' });
    expect(parsed.regions[3]).toMatchObject({ start: 7, end: 8, summary: '260 bytes' });
    expect(parsed.regions[5]).toMatchObject({ start: 12, end: 12 });
  });

  it('preserves the exact 64-bit content size and diagnoses a size mismatch', () => {
    const input = Uint8Array.of(...magic, 0xe0, ...Array(8).fill(255), 1, 0, 0);
    const parsed = format.parse(input);
    expect(parsed.regions[2].summary).toBe('18446744073709551615 bytes');
    expect(parsed.diagnostics).toMatchObject([{ code: 'CONTENT_SIZE_MISMATCH', start: 5, end: 12 }]);
  });

  it('uses the frame window to bound regenerated RLE output', () => {
    const parsed = format.parse(Uint8Array.of(...magic, 0, 0, 0x0b, 0x20, 0, 0xff));
    expect(parsed.diagnostics).toMatchObject([{ code: 'BLOCK_SIZE_LIMIT', start: 6, end: 8 }]);
  });

  it('accepts an empty skippable frame and a zero-length raw frame in sequence', () => {
    const input = Uint8Array.of(0x50, 0x2a, 0x4d, 0x18, 0, 0, 0, 0, ...magic, 0x20, 0, 1, 0, 0);
    const parsed = format.parse(input);
    expect(parsed.diagnostics).toEqual([]);
    expect((parsed.data as ZstdData).frames).toHaveLength(2);
    expect(parsed.regions.at(-1)).toMatchObject({ start: 14, end: 16 });
  });

  it.each([
    [[...magic, 8, ...magic], 'RESERVED_DESCRIPTOR_BIT', 4],
    [[...magic, 0x20, 0, 7, 0, 0, ...magic], 'RESERVED_BLOCK_TYPE', 6],
    [[...magic, 0x20, 0, 5, 0, 0], 'SHORT_COMPRESSED_BLOCK', 6],
    [[...station.build(), 0xff, 0xff, 0xff, 0xff], 'BAD_MAGIC', 49],
    [[0x50, 0x2a, 0x4d, 0x18, 255, 255, 255, 255], 'TRUNCATED_FIELD', 7],
  ] as const)('diagnoses malformed framing %#', (input, code, start) => {
    expect(format.parse(Uint8Array.from(input)).diagnostics[0]).toMatchObject({ code, start });
  });

  it('bounds inspection of a long run of empty blocks', () => {
    const input = new Uint8Array(50000);
    input.set([...magic, 0, 0]);
    const parsed = format.parse(input);
    expect(parsed.diagnostics).toMatchObject([{ code: 'INSPECTION_LIMIT', end: input.length - 1 }]);
    expect(parsed.regions.at(-1)?.end).toBe(input.length - 1);
  });

  it.each([station, capture])('keeps every region and diagnostic in bounds for every prefix of $id', fixture => {
    const input = fixture.build();
    for (let n = 0; n <= input.length; n++) {
      const parsed = format.parse(input.subarray(0, n));
      let next = 0;
      for (const r of parsed.regions) {
        expect(r.start).toBe(next);
        expect(r.end).toBeGreaterThanOrEqual(r.start);
        expect(r.end).toBeLessThan(n);
        next = r.end + 1;
      }
      expect(next).toBe(n);
      for (const d of parsed.diagnostics) {
        if (n === 0) {
          expect(d.start).toBeUndefined();
        } else {
          expect(d.start).toBeGreaterThanOrEqual(0);
          expect(d.end).toBeGreaterThanOrEqual(d.start!);
          expect(d.end).toBeLessThan(n);
        }
      }
      if (fixture === station && n < input.length) expect(parsed.diagnostics).toHaveLength(1);
    }
  });
});

describe('Zstandard lens selection', () => {
  it('follows a hex selection and sends bitfield byte ranges back to the workbench', () => {
    const bytes = station.build();
    const parsed = format.parse(bytes);
    const selection: SelectionState = { regionId: null, activeBytes: [41], hoverByte: null };
    const onSelect = vi.fn();
    render(createElement(format.Lens, { bytes, parsed, selection, onSelect }));
    expect(screen.getByRole('button', { name: 'Compressed data', pressed: true })).toBeDefined();
    fireEvent.click(screen.getByRole('button', { name: 'Block size 18' }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: parsed.regions[7].id, activeBytes: [24, 25, 26] });
  });
});
