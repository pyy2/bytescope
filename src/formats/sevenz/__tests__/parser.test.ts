import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import type { ParsedFile } from '../../../core/types';
import { format } from '../index';
import type { SevenZData } from '../parser';

const [clean, altered] = format.samples;
const dataOf = (parsed: ParsedFile) => parsed.data as SevenZData;

function checkBounds(parsed: ParsedFile, length: number) {
  for (const region of flattenRegions(parsed.regions)) {
    expect(region.start).toBeGreaterThanOrEqual(0);
    expect(region.start).toBeLessThanOrEqual(region.end);
    expect(region.end).toBeLessThan(length);
    for (const field of region.fields ?? []) {
      expect(field.offset!).toBeGreaterThanOrEqual(region.start);
      expect(field.offset! + field.length! - 1).toBeLessThanOrEqual(region.end);
    }
  }
  for (const issue of parsed.diagnostics) {
    if (!length) {
      expect(issue.start).toBeUndefined();
      expect(issue.end).toBeUndefined();
    } else {
      expect(issue.start!).toBeGreaterThanOrEqual(0);
      expect(issue.start!).toBeLessThanOrEqual(issue.end!);
      expect(issue.end!).toBeLessThan(length);
    }
  }
}

describe('7-Zip Archive', () => {
  it('requires the full six-byte signature, regardless of filename', () => {
    const bytes = clean.build();
    expect(format.extensions).toEqual(['7z']);
    expect(format.detect(bytes, 'no-extension')).toBe(true);
    expect(format.detect(bytes.subarray(0, 6))).toBe(true);
    for (let i = 0; i < 6; i++) {
      expect(format.detect(bytes.subarray(0, i), 'notes.7z')).toBe(false);
      const damaged = clean.build();
      damaged[i] ^= 1;
      expect(format.detect(damaged, 'notes.7z')).toBe(false);
      expect(format.parse(damaged).diagnostics[0]).toMatchObject({ code: 'BAD_SIGNATURE', start: i, end: i });
    }
    expect(format.detect(Uint8Array.of(0x50, 0x4b, 3, 4, 0, 0), 'notes.7z')).toBe(false);
  });

  it('reads exact signature fields, both CRCs, and the offset relative to byte 32', () => {
    const parsed = format.parse(clean.build());
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['signature', 0, 31], ['packed', 32, 99], ['next', 100, 125],
    ]);
    expect(parsed.regions[0].fields?.map(f => [f.key, f.offset, f.length, f.value])).toEqual([
      ['Signature', 0, 6, '37 7A BC AF 27 1C'],
      ['ArchiveVersion', 6, 2, '0.4'],
      ['StartHeaderCRC', 8, 4, '0xFBC99C6A'],
      ['NextHeaderOffset', 12, 8, '68'],
      ['NextHeaderSize', 20, 8, '26'],
      ['NextHeaderCRC', 28, 4, '0x3075EAEA'],
    ]);
    expect(dataOf(parsed)).toMatchObject({
      startCRC: { stored: 0xfbc99c6a, calculated: 0xfbc99c6a },
      nextCRC: { stored: 0x3075eaea, calculated: 0x3075eaea },
      nextStart: '100', kind: 'Encoded header',
    });
    expect(parsed.regions[2].children?.map(r => [r.name, r.start, r.end])).toEqual([
      ['kEncodedHeader', 100, 100], ['kPackInfo', 101, 103], ['kSize', 104, 105],
      ['kEnd', 106, 106], ['kUnPackInfo', 107, 107], ['kFolder', 108, 115],
      ['kCodersUnPackSize', 116, 117], ['kCRC', 118, 123], ['kEnd', 124, 124],
      ['kEnd', 125, 125],
    ]);
    expect(parsed.regions[2].children?.[5].summary).toContain('LZMA2');
    expect(parsed.bloat.map(b => b.bytes)).toEqual([32, 68, 26]);
  });

  it('parses views relative to their byteOffset', () => {
    const fixture = clean.build();
    const backing = new Uint8Array(fixture.length + 13);
    backing.set(fixture, 11);
    expect(format.parse(backing.subarray(11, 11 + fixture.length))).toEqual(format.parse(fixture));
  });

  it('locates a stale directory CRC and trailing bytes independently', () => {
    const bytes = altered.build();
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toMatchObject([
      { code: 'NEXT_HEADER_CRC_MISMATCH', severity: 'error', start: 28, end: 31 },
      { code: 'TRAILING_DATA', severity: 'warning', start: 96, end: 107 },
    ]);
    const name = parsed.regions[2].children?.find(r => r.name === 'kName');
    expect(name).toMatchObject({ start: 71, end: 93 });
    expect(name?.summary).toContain('Notes.txt');
    expect(dataOf(parsed).kind).toBe('Plain header');
    bytes[8] ^= 1;
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'START_HEADER_CRC_MISMATCH', start: 8, end: 11 });
  });

  it.each([clean, altered])('bounds every parsed prefix of $name, including empty input', fixture => {
    const bytes = fixture.build();
    for (let size = 0; size <= bytes.length; size++) {
      const parsed = format.parse(bytes.subarray(0, size));
      checkBounds(parsed, size);
      if (size < (fixture === clean ? 126 : 96)) expect(parsed.diagnostics.length).toBeGreaterThan(0);
    }
  });

  it('preserves full-width offsets and sizes without rounding into the file', () => {
    const bytes = clean.build();
    const view = new DataView(bytes.buffer);
    const max = (1n << 64n) - 1n;
    view.setBigUint64(20, max, true);
    let parsed = format.parse(bytes);
    expect(dataOf(parsed).nextSize).toBe(String(max));
    expect(dataOf(parsed).nextCRC?.calculated).toBeUndefined();
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code: 'SHORT_NEXT_HEADER', start: 20, end: 27 }));
    checkBounds(parsed, bytes.length);
    view.setBigUint64(12, max, true);
    parsed = format.parse(bytes);
    expect(dataOf(parsed).nextStart).toBe(String(max + 32n));
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code: 'NEXT_HEADER_OFFSET_OUT_OF_RANGE', start: 12, end: 19 }));
    expect(parsed.regions.map(r => r.id)).toEqual(['signature', 'packed']);
  });

  it('reads multi-byte property lengths and skips opaque payloads within their framing', () => {
    const bytes = new Uint8Array(32 + 139);
    bytes.set(clean.build().subarray(0, 32));
    const view = new DataView(bytes.buffer);
    view.setBigUint64(12, 0n, true);
    view.setBigUint64(20, 139n, true);
    bytes.set([1, 2, 0x19, 0x80, 132], 32);
    bytes.fill(0x17, 37, 169);
    const parsed = format.parse(bytes);
    const records = parsed.regions[1].children!;
    expect(records.map(r => r.name)).toEqual(['kHeader', 'kArchiveProperties', 'kDummy', 'kEnd', 'kEnd']);
    expect(records[2]).toMatchObject({ start: 34, end: 168 });
    expect(parsed.diagnostics.map(d => d.code)).toEqual(['START_HEADER_CRC_MISMATCH', 'NEXT_HEADER_CRC_MISMATCH']);
  });

  it('stops on an incomplete property operand or unsupported root ID', () => {
    const bytes = clean.build();
    bytes.fill(0xff, 122);
    bytes[100] = 0x05;
    expect(format.parse(bytes).diagnostics.at(-1)).toMatchObject({ code: 'UNEXPECTED_PROPERTY', start: 100 });
    bytes[100] = 0x17;
    bytes[104] = 0x09;
    bytes[105] = 0xff;
    const parsed = format.parse(bytes.subarray(0, 107));
    expect(parsed.diagnostics.at(-1)?.code).toBe('SHORT_PROPERTY');
    checkBounds(parsed, 107);
  });

  it('accepts a signature header describing an empty archive', () => {
    const bytes = new Uint8Array(32);
    bytes.set(clean.build().subarray(0, 8));
    // CRC32 of the 20 zero bytes in StartHeader.
    new DataView(bytes.buffer).setUint32(8, 0x0fd59b8d, true);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(dataOf(parsed).kind).toBe('Empty archive');
    expect(parsed.regions).toHaveLength(1);
  });
});

describe('7-Zip lens selection', () => {
  afterEach(cleanup);

  it('links offsets and IDs to the hex view and follows external byte selection', () => {
    const bytes = clean.build();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const props = { bytes, parsed, onSelect, selection: { activeBytes: [13], regionId: 'signature', hoverByte: null } };
    const { rerender } = render(createElement(format.Lens, props));
    const offset = screen.getByRole('button', { name: 'NextHeaderOffset' });
    expect(offset.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(offset);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'signature', activeBytes: [12, 13, 14, 15, 16, 17, 18, 19] });
    fireEvent.click(screen.getByRole('button', { name: /Go to header/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'next', activeBytes: [100] });
    const folder = screen.getByRole('button', { name: /kFolder/ });
    fireEvent.click(folder);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'property-108', activeBytes: [108] });
    rerender(createElement(format.Lens, {
      ...props, selection: { activeBytes: [113], regionId: null, hoverByte: null },
    }));
    expect(folder.getAttribute('aria-pressed')).toBe('true');
    expect(offset.getAttribute('aria-pressed')).toBe('false');
  });
});
