import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ParsedFile } from '../../../core/types';
import { format } from '../index';
import type { Lz4Region } from '../parser';

const magic = [4, 0x22, 0x4d, 0x18];
const endMark = [0, 0, 0, 0];
const clean = format.samples[0].build;
const altered = format.samples[1].build;

function expectBounds(parsed: ParsedFile, length: number) {
  let next = 0;
  for (const region of parsed.regions) {
    expect(region.start).toBe(next);
    expect(region.end).toBeGreaterThanOrEqual(region.start);
    expect(region.end).toBeLessThan(length);
    next = region.end + 1;
  }
  expect(next).toBe(length);
  for (const d of parsed.diagnostics) {
    if (length === 0) {
      expect(d.start).toBeUndefined();
      expect(d.end).toBeUndefined();
    } else {
      expect(d.start).toBeGreaterThanOrEqual(0);
      expect(d.end).toBeGreaterThanOrEqual(d.start!);
      expect(d.end).toBeLessThan(length);
    }
  }
}

describe('LZ4 Frame', () => {
  it('requires the complete standard magic regardless of filename', () => {
    expect(format.detect(clean(), 'weather.bin')).toBe(true);
    expect(format.detect(Uint8Array.from(magic))).toBe(true);
    for (const input of [[], magic.slice(0, 3), [4, 0x22, 0x4d, 0], [0x50, 0x2a, 0x4d, 0x18], [0x50, 0x4b, 3, 4]]) {
      expect(format.detect(Uint8Array.from(input), 'archive.lz4')).toBe(false);
    }
  });

  it('maps both encodings and verifies the descriptor, blocks, and decoded content', () => {
    const bytes = Uint8Array.from([0xff, ...clean(), 0xee]).subarray(1, 65);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const regions = parsed.regions as Lz4Region[];
    expect(regions.map(r => [r.part, r.start, r.end])).toEqual([
      ['magic', 0, 3], ['flg', 4, 4], ['bd', 5, 5], ['size', 6, 13], ['hc', 14, 14],
      ['word', 15, 18], ['raw', 19, 28], ['bc', 29, 32],
      ['word', 33, 36], ['packed', 37, 51], ['bc', 52, 55], ['end', 56, 59], ['cc', 60, 63],
    ]);
    expect(regions[1].fields?.map(f => f.value)).toEqual(['1', 'Independent', 'Present', 'Present', 'Present', '0', 'Absent']);
    expect(regions[2].fields?.[1].value).toBe('64 KiB (code 4)');
    expect(regions[3].fields?.[0]).toEqual({ key: 'Content size', value: '55', offset: 6, length: 8 });
    expect(regions[5].fields?.map(f => f.value)).toEqual(['Uncompressed', '10']);
    expect(regions[8].fields?.map(f => f.value)).toEqual(['Compressed', '15']);
    expect(regions[9].summary).toBe('15 stored bytes → 45 decoded bytes');
    expect(regions.filter(r => ['hc', 'bc', 'cc'].includes(r.part)).map(r => r.summary)).toEqual([
      '0x45 · verified', '0x403AA830 · verified', '0xDE36401C · verified', '0x7CF5C943 · verified',
    ]);
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(bytes.length);
    expectBounds(parsed, bytes.length);
  });

  it('locates both checksum failures caused by the changed station ID', () => {
    const parsed = format.parse(altered());
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['CHECKSUM_MISMATCH', 29, 32], ['CHECKSUM_MISMATCH', 60, 63],
    ]);
    expect(parsed.regions.find(r => r.start === 52)?.summary).toContain('verified');
  });

  it('reports incomplete input at every cut and keeps byte ranges inside the input', () => {
    for (const sample of [clean(), altered()]) {
      for (let n = 0; n < sample.length; n++) {
        const parsed = format.parse(sample.subarray(0, n));
        expect(parsed.diagnostics.some(d => d.severity === 'error')).toBe(true);
        expectBounds(parsed, n);
      }
    }
  });

  it('distinguishes an empty stored block with a checksum from the EndMark', () => {
    const hashOfEmpty = [5, 0x5d, 0xcc, 2];
    const bytes = Uint8Array.from([...magic, 0x74, 0x40, 0xbd, 0, 0, 0, 0x80, ...hashOfEmpty, ...endMark, ...hashOfEmpty]);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.find(r => r.start === 7)?.fields?.[1].value).toBe('0');
    expectBounds(parsed, bytes.length);
  });

  it('decodes references into preceding linked blocks and checks the stream checksum', () => {
    const text = (s: string) => Array.from(new TextEncoder().encode(s));
    const bytes = Uint8Array.from([
      ...magic, 0x44, 0x40, 0x5e,
      1, 0, 0, 0x80, ...text('s'),
      5, 0, 0, 0x80, ...text('ensor'),
      9, 0, 0, 0, 8, 6, 0, 0x50, ...text(' END\n'),
      ...endMark, 0xad, 0xaa, 0x54, 0x6c,
    ]);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.at(-1)?.summary).toContain('verified');
  });

  it('reads optional dictionary IDs and identifies checks that require external history', () => {
    const bytes = Uint8Array.from([
      ...magic, 0x65, 0x40, 0x78, 0x56, 0x34, 0x12, 0x3f,
      9, 0, 0, 0, 8, 6, 0, 0x50, 1, 2, 3, 4, 5, ...endMark, 1, 2, 3, 4,
    ]);
    const parsed = format.parse(bytes);
    expect(parsed.regions.find(r => r.start === 6)?.summary).toBe('0x12345678');
    expect(parsed.diagnostics.map(d => [d.code, d.start])).toEqual([['DICTIONARY_REQUIRED', 16]]);
    expect(parsed.regions.at(-1)?.summary).toContain('unavailable');
  });

  it('handles concatenated and interleaved skippable frames and flags trailing bytes', () => {
    const skip = [0x5f, 0x2a, 0x4d, 0x18, 2, 0, 0, 0, 0xaa, 0xbb];
    const bytes = Uint8Array.from([...clean(), ...skip, ...clean(), 0xfe]);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics.map(d => [d.code, d.start])).toEqual([['TRAILING_DATA', 138]]);
    expect(parsed.summary).toBe('2 frames · 4 data blocks');
    expectBounds(parsed, bytes.length);
  });

  it('flags damaged descriptor fields, size words, and match offsets at their source', () => {
    for (const [pos, value, code, offset] of [
      [0, 0, 'BAD_MAGIC', 0], [4, 0xfc, 'INVALID_FLG', 4], [4, 0x7e, 'INVALID_FLG', 4],
      [5, 0x30, 'INVALID_BD', 5], [5, 0x41, 'INVALID_BD', 5],
      [14, 0, 'CHECKSUM_MISMATCH', 14], [18, 0xff, 'BLOCK_TOO_LARGE', 15],
      [43, 0, 'INVALID_BLOCK', 43],
    ] as const) {
      const bytes = clean();
      bytes[pos] = value;
      const parsed = format.parse(bytes);
      expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code, start: offset }));
      expectBounds(parsed, bytes.length);
    }
    const bytes = clean();
    bytes.fill(255, 6, 14);
    const parsed = format.parse(bytes);
    expect(parsed.regions[3].summary).toBe('18446744073709551615 decoded bytes');
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code: 'CONTENT_SIZE_MISMATCH', start: 6, end: 13 }));
  });

  it('keeps the visual block navigator and descriptor bits synchronized with hex selection', () => {
    const bytes = clean();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const selection = { regionId: null, activeBytes: [44], hoverByte: null };
    const props = { bytes, parsed, onSelect, selection };
    const lens = render(createElement(format.Lens, props));
    expect(lens.getByRole('button', { name: 'Inspect block 2' }).getAttribute('aria-pressed')).toBe('true');
    expect(lens.getByRole('button', { name: 'Compressed data at 0x0025' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lens.getByRole('button', { name: 'Inspect FLG bits' }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'lz4-4', activeBytes: [4] });
    lens.rerender(createElement(format.Lens, { ...props, selection: { ...selection, regionId: 'lz4-4', activeBytes: [4] } }));
    expect(lens.getByRole('button', { name: 'Inspect FLG bits' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lens.getByRole('button', { name: 'Inspect block 2' }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'lz4-33', activeBytes: [33, 34, 35, 36] });
  });
});
