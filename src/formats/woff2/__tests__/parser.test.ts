import { brotliDecompressSync } from 'node:zlib';
import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { parseWoff2, type Woff2Data } from '../parser';

const clean = format.samples[0].build();
const forensic = format.samples[1].build();

function withDirectory(directory: number[], count = 1, collection = false) {
  const bytes = new Uint8Array(48 + directory.length);
  bytes.set(clean.subarray(0, 48));
  bytes.set(directory, 48);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, bytes.length);
  view.setUint16(12, count);
  if (collection) view.setUint32(4, 0x74746366);
  return bytes;
}

describe('WOFF2 Web Font', () => {
  it('requires the complete case-sensitive wOF2 signature regardless of filename', () => {
    expect(format.extensions).toEqual(['woff2']);
    expect(format.detect(clean, 'unknown.bin')).toBe(true);
    expect(format.detect(clean.subarray(0, 4))).toBe(true);
    for (const prefix of ['', 'wOF', 'wOFF', 'WOFF', 'wof2', 'OTTO', '%PDF', 'PK\x03\x04', '\x89PNG', '\x7fELF', 'SQLite format 3', '\0asm']) {
      expect(format.detect(Uint8Array.from(prefix, c => c.charCodeAt(0)), 'renamed.woff2')).toBe(false);
    }
  });

  it('maps all 48 header bytes and directory entries relative to a supplied subarray', () => {
    const backing = new Uint8Array(clean.length + 21);
    backing.set(clean, 17);
    const parsed = parseWoff2(backing.subarray(17, 17 + clean.length));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[0].fields?.map(f => [f.key, f.offset, f.length, f.value])).toEqual([
      ['signature', 0, 4, 'wOF2'], ['flavor', 4, 4, 'TrueType (0x00010000)'],
      ['length', 8, 4, '476'], ['numTables', 12, 2, '10'], ['reserved', 14, 2, '0'],
      ['totalSfntSize', 16, 4, '1064'], ['totalCompressedSize', 20, 4, '404'],
      ['majorVersion', 24, 2, '1'], ['minorVersion', 26, 2, '0'],
      ['metaOffset', 28, 4, '0'], ['metaLength', 32, 4, '0'], ['metaOrigLength', 36, 4, '0'],
      ['privOffset', 40, 4, '0'], ['privLength', 44, 4, '0'],
    ]);
    expect(parsed.regions.map(r => [r.start, r.end])).toEqual([
      [0, 47], [48, 49], [50, 51], [52, 54], [55, 56], [57, 58], [59, 60],
      [61, 63], [64, 65], [66, 68], [69, 70], [71, 474], [475, 475],
    ]);
    const { tables, compression } = parsed.data as Woff2Data;
    expect(tables.map(t => [t.tag, t.original.value, t.transformed?.value])).toEqual([
      ['OS/2', 96, undefined], ['cmap', 60, undefined], ['glyf', 88, 97],
      ['head', 54, undefined], ['hhea', 36, undefined], ['hmtx', 12, undefined], ['loca', 8, 0],
      ['maxp', 32, undefined], ['name', 462, undefined], ['post', 40, undefined],
    ]);
    expect(tables[8].original).toEqual({ offset: 67, length: 2, value: 462 });
    expect(compression).toEqual({ input: 889, compressed: 404 });
    expect(brotliDecompressSync(clean.subarray(71, 475))).toHaveLength(889);
    expect(parsed.bloat.reduce((total, s) => total + s.bytes, 0)).toBe(clean.length);
  });

  it('diagnoses the forged private-data pointer at its header field', () => {
    const parsed = parseWoff2(forensic);
    expect(parsed.diagnostics).toEqual([
      expect.objectContaining({ code: 'OVERLAPPING_BLOCK', start: 40, end: 43 }),
    ]);
    expect(parsed.regions.some(r => r.id === 'private')).toBe(false);
  });

  it('honors explicit tags, null outline transforms and hmtx version 1', () => {
    const bytes = withDirectory([
      63, 84, 69, 83, 84, 0x8f, 0xff, 0xff, 0xff, 0x7f,
      0xca, 12, 0xcb, 6, 0x43, 16, 8, 62, 1,
    ], 5);
    const { tables } = parseWoff2(bytes).data as Woff2Data;
    expect(tables.map(t => [t.tag, t.tagIndex, t.version, t.original.value, t.transformed?.value])).toEqual([
      ['TEST', 63, 0, 0xffffffff, undefined], ['glyf', 10, 3, 12, undefined],
      ['loca', 11, 3, 6, undefined], ['hmtx', 3, 1, 16, 8], ['Sill', 62, 0, 1, undefined],
    ]);
  });

  it.each([
    [[0, 0x80, 1], 'BASE128_LEADING_ZERO', 49, 49],
    [[0, 0x90, 0x80, 0x80, 0x80, 0], 'BASE128_OVERFLOW', 49, 53],
    [[0, 0x81, 0x80, 0x80, 0x80, 0x80, 0], 'BASE128_TOO_LONG', 49, 53],
    [[0, 0x81], 'TRUNCATED_DIRECTORY', 49, 49],
    [[63, 65, 66], 'TRUNCATED_DIRECTORY', 49, 50],
    [[0x41, 1], 'UNKNOWN_TRANSFORM', 48, 48],
  ] as const)('stops at a malformed directory field %j', (directory, code, start, end) => {
    const parsed = parseWoff2(withDirectory([...directory]));
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code, start, end }));
    expect(parsed.regions.some(r => r.id === 'brotli')).toBe(false);
  });

  it('accounts for a collection directory before locating the shared Brotli block', () => {
    const collection = [0, 1, 0, 0, 253, 0, 1, 1, 0, 1, 0, 0, 0];
    const bytes = withDirectory([1, 54, ...collection, 0x3b], 1, true);
    new DataView(bytes.buffer).setUint32(20, 1);
    const parsed = parseWoff2(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[2]).toMatchObject({ id: 'collection', start: 50, end: 62 });
    expect(parsed.regions[3]).toMatchObject({ id: 'brotli', start: 63, end: 63 });
    bytes[62] = 1;
    expect(parseWoff2(bytes).diagnostics[0]).toMatchObject({ code: 'BAD_TABLE_INDEX', start: 62 });
  });

  it('distinguishes optional blocks from alignment bytes and trailing data', () => {
    const bytes = new Uint8Array(484);
    bytes.set(clean);
    const header = new DataView(bytes.buffer);
    header.setUint32(8, 484);
    header.setUint32(28, 476);
    header.setUint32(32, 3);
    header.setUint32(36, 10);
    header.setUint32(40, 480);
    header.setUint32(44, 4);
    const parsed = parseWoff2(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.slice(-3).map(r => [r.id, r.start, r.end])).toEqual([
      ['metadata', 476, 478], ['gap-479', 479, 479], ['private', 480, 483],
    ]);
    bytes[479] = 1;
    expect(parseWoff2(bytes).diagnostics[0]).toMatchObject({ code: 'EXTRANEOUS_DATA', start: 479, end: 479 });
    header.setUint32(44, 0xffffffff);
    expect(parseWoff2(bytes).diagnostics).toContainEqual(expect.objectContaining({ code: 'BLOCK_BOUNDS', start: 40 }));
    bytes[479] = 0;
    header.setUint32(44, 3);
    expect(parseWoff2(bytes).diagnostics[0]).toMatchObject({ code: 'EXTRANEOUS_DATA', start: 483, end: 483 });
  });

  it('returns bounded regions, fields and diagnostics for every prefix of both specimens', () => {
    for (const sample of [clean, forensic]) {
      for (let n = 0; n <= sample.length; n++) {
        const parsed = parseWoff2(sample.subarray(0, n));
        if (n < sample.length && !parsed.diagnostics.length) throw Error(`Missing diagnostic at ${n}`);
        for (const { start, end, fields } of parsed.regions) {
          if (start < 0 || start > end || end >= n) throw Error(`Invalid region at ${n}`);
          for (const field of fields ?? []) {
            if (field.offset! < start || field.offset! + field.length! - 1 > end) throw Error(`Invalid field at ${n}`);
          }
        }
        for (const { start, end } of parsed.diagnostics) {
          if (n === 0) expect([start, end]).toEqual([undefined, undefined]);
          else if (start === undefined || end === undefined || start < 0 || start > end || end >= n) {
            throw Error(`Invalid diagnostic at ${n}`);
          }
        }
      }
    }
  });

  it('syncs header, encoded lengths and Brotli selections with the byte inspector', () => {
    const parsed = parseWoff2(clean);
    const onSelect = vi.fn();
    const lens = (regionId: string, activeBytes: number[]) => createElement(format.Lens, {
      bytes: clean, parsed, onSelect, selection: { regionId, activeBytes, hoverByte: null },
    });
    const ui = render(lens('header', [20]));
    const size = ui.getByRole('button', { name: 'totalCompressedSize 404' });
    expect(size.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(size);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'header', activeBytes: [20, 21, 22, 23] });

    fireEvent.click(ui.getByRole('button', { name: 'Next directory entries' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'table-8', activeBytes: [66] });
    ui.rerender(lens('table-8', [68]));
    const length = ui.getByRole('button', { name: /Original length · UIntBase128.*83 4E/ });
    expect(length.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(length);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'table-8', activeBytes: [67, 68] });

    expect(ui.getByText('45.4% of input')).toBeTruthy();
    fireEvent.click(ui.getByRole('button', { name: 'Select the shared Brotli stream' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'brotli', activeBytes: [71] });
  });
});
