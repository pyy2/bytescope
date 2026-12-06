import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import type { ByteRegion, ParsedFile } from '../../../core/types';
import { format } from '../index';
import type { AvifData } from '../parser';

const clean = () => format.samples[0].build();
const damaged = () => format.samples[1].build();
const ascii = (s: string) => Array.from(s, c => c.charCodeAt(0));
const u32 = (n: number) => [n >>> 24, n >>> 16 & 255, n >>> 8 & 255, n & 255];

function box(type: string, ...parts: number[][]) {
  const body = parts.flat();
  return [...u32(8 + body.length), ...ascii(type), ...body];
}

function data(parsed: ParsedFile) {
  return parsed.data as AvifData;
}

function checkBounds(bytes: Uint8Array) {
  const parsed = format.parse(bytes);
  function valid(r: ByteRegion): boolean {
    if (r.start < 0 || r.end < r.start || r.end >= bytes.length) return false;
    if (r.fields?.some(f => f.offset !== undefined &&
      (f.offset < r.start || f.offset + (f.length ?? 1) - 1 > r.end))) return false;
    return r.children?.every(c => c.start >= r.start && c.end <= r.end && valid(c)) ?? true;
  }
  expect(parsed.regions.every(valid)).toBe(true);
  expect(parsed.diagnostics.every(d => bytes.length === 0 ||
    (d.start !== undefined && d.end !== undefined && d.start >= 0 && d.end >= d.start && d.end < bytes.length))).toBe(true);
  return parsed;
}

describe('file type detection', () => {
  it('checks major and compatible brands within the framed ftyp box', () => {
    expect(format.detect(clean(), 'unknown.bin')).toBe(true);
    expect(format.detect(Uint8Array.from(box('ftyp', ascii('heic'), u32(0))))).toBe(true);
    expect(format.detect(Uint8Array.from(box('ftyp', ascii('mif1'), u32(1), ascii('heic'))))).toBe(true);
    const extended = Uint8Array.from([...u32(1), ...ascii('ftyp'), ...u32(0), ...u32(24), ...ascii('avif'), ...u32(0)]);
    expect(format.detect(extended)).toBe(true);
    expect(format.detect(extended.subarray(0, 15))).toBe(false);
    const eof = clean().subarray(0, 32);
    eof.fill(0, 0, 4);
    expect(format.detect(eof)).toBe(true);
  });

  it('rejects unrelated files, truncated headers, and brands outside ftyp', () => {
    const movie = box('ftyp', ascii('isom'), u32(0), ascii('mp42'));
    const inputs = [
      [...movie, ...box('free', ascii('heic'))], ascii('ftypavif'), [...u32(12), ...ascii('ftypavif')],
      [...u32(18), ...ascii('ftypavif'), ...u32(0), 0, 0], [...u32(1), ...ascii('ftyp'), ...Array(8).fill(255)],
      ascii('SQLite format 3\0'), ascii('%PDF-1.7'), [0, 97, 115, 109], [80, 75, 3, 4],
      [137, 80, 78, 71], [127, 69, 76, 70],
    ];
    for (const input of inputs) {
      for (const name of ['report.bin', 'image.heic', 'image.avif']) {
        expect(format.detect(Uint8Array.from(input), name)).toBe(false);
      }
    }
  });
});

describe('HEIF image item directory', () => {
  it('maps the clean image to its metadata fields, properties, extents and coded units', () => {
    const backing = new Uint8Array(420);
    backing.set(clean(), 9);
    const bytes = backing.subarray(9, 409);
    const parsed = checkBounds(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['ftyp', 0, 31], ['meta', 32, 266], ['mdat', 267, 399],
    ]);
    expect(parsed.bloat.reduce((sum, s) => sum + s.bytes, 0)).toBe(bytes.length);
    const { brand, handler, primary, items } = data(parsed);
    expect(brand).toBe('avif');
    expect(handler?.fields).toContainEqual({ key: 'Handler type', value: 'pict', offset: 60, length: 4 });
    expect(primary).toMatchObject({ id: 1, region: { start: 77, end: 90 } });
    expect(primary?.region.fields).toContainEqual({ key: 'Primary item ID', value: '1', offset: 89, length: 2 });
    expect(items).toHaveLength(1);
    const [item] = items;
    expect(item.type).toBe('av01');
    expect(item.properties.map(p => p.name)).toEqual(['ispe', 'pixi', 'av1C', 'colr']);
    expect(item.dimensions).toMatchObject({ width: 96, height: 64, region: { start: 177, end: 196 } });
    expect(item.dimensions?.region.fields).toEqual(expect.arrayContaining([
      { key: 'Width', value: '96', offset: 189, length: 4 },
      { key: 'Height', value: '64', offset: 193, length: 4 },
    ]));
    const extent = item.location!.extents[0];
    expect(extent).toMatchObject({ offset: 275, length: 125, source: { start: 113, end: 120 },
      payload: { start: 275, end: 399 } });
    expect(extent.payload?.children?.map(r => [r.name, r.start, r.end])).toEqual([
      ['Temporal delimiter', 275, 276], ['Sequence header', 277, 284], ['Frame', 285, 399],
    ]);
  });

  it('points to the stale iloc record and excludes padding from the image payload', () => {
    const parsed = checkBounds(damaged());
    expect(parsed.diagnostics).toEqual([expect.objectContaining({ code: 'EXTENT_STORAGE', start: 113, end: 120 })]);
    expect(data(parsed).items[0].location!.extents[0].payload).toBeUndefined();
    expect(parsed.bloat.find(b => b.label === 'free')?.bytes).toBe(1032);
    expect(parsed.regions.at(-1)?.start).toBe(1299);
  });

  it('maps a 32-bit primary item and associates ispe by property index', () => {
    const id = u32(65537);
    const ftyp = box('ftyp', ascii('heic'), u32(0), ascii('mif1'));
    const pitm = box('pitm', [1, 0, 0, 0], id);
    const infe = box('infe', [3, 0, 0, 0], id, [0, 0], ascii('hvc1'), [0]);
    const ipma = box('ipma', [1, 0, 0, 1], u32(1), id, [1, 0x80, 2]);
    const ispe = (width: number) => box('ispe', u32(0), u32(width), u32(80));
    const iprp = box('iprp', ipma, box('ipco', ispe(24), ispe(120)));
    const iloc = box('iloc', [2, 0, 0, 0, 0x48, 0x40], u32(1), id, [0, 1, 0, 0],
      u32(1), [0, 1], u32(1), u32(0), u32(3));
    const handler = box('hdlr', u32(0), u32(0), ascii('pict'), Array(13).fill(0));
    const meta = box('meta', u32(0), handler, pitm, box('iinf', u32(0), [0, 1], infe), iprp,
      iloc, box('idat', [0, 0, 0xff, 0xff, 0xff]));
    const bytes = Uint8Array.from([...ftyp, ...meta]);
    const parsed = checkBounds(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const { primary, items } = data(parsed);
    expect(primary?.id).toBe(65537);
    expect(items[0]).toMatchObject({ type: 'hvc1', dimensions: { width: 120, height: 80 } });
    expect(items[0].location?.extents[0].payload).toMatchObject({ start: bytes.length - 3,
      end: bytes.length - 1, children: [] });
  });

  it('follows an AV1 unit across discontiguous extents in logical order', () => {
    const bytes = clean();
    const u8 = (a: number, b: number) => Array.from(bytes.subarray(a, b));
    // Put the frame header at the end of the first extent and its size at the beginning of the second.
    const iloc = box('iloc', u32(0), [0x44, 0, 0, 1, 0, 1, 0, 0, 0, 2],
      u32(397), u32(11), u32(283), u32(114));
    const meta = box('meta', u8(40, 91), iloc, u8(121, 267));
    const parsed = checkBounds(Uint8Array.from([...u8(0, 32), ...meta, ...box('mdat', u8(286, 400), u8(275, 286))]));
    expect(parsed.diagnostics).toEqual([]);
    const [first, second] = data(parsed).items[0].location!.extents;
    expect(first.payload?.children?.at(-1)).toMatchObject({ name: 'Frame', start: 407, end: 407 });
    expect(second.payload?.children).toMatchObject([{ name: 'Frame', start: 283, end: 396 }]);
  });

  it('diagnoses invalid property indices, broken OBUs and unsupported locations', () => {
    const bytes = clean();
    bytes[263] = 100;
    bytes[286] = 127;
    bytes[110] = 1;
    const parsed = checkBounds(bytes);
    expect(parsed.diagnostics.map(d => d.code)).toEqual(['UNKNOWN_PROPERTY', 'UNRESOLVED_EXTENT']);
    bytes[110] = 0;
    expect(checkBounds(bytes).diagnostics).toContainEqual(expect.objectContaining({ code: 'SHORT_OBU', start: 285 }));
  });

  it('bounds all regions and diagnostics at every possible truncation of both samples', () => {
    for (const bytes of [clean(), damaged()]) {
      for (let n = 0; n <= bytes.length; n++) checkBounds(bytes.subarray(0, n));
    }
  });

  it('handles damaged size fields, unsafe integers and non-progressing extent records', () => {
    for (const p of [0, 32, 44, 77, 91, 121, 135, 161, 169, 177, 197, 213, 225, 244, 267]) {
      for (const size of [0, 1, 3, 8, 0xffffffff]) {
        const bytes = clean();
        new DataView(bytes.buffer).setUint32(p, size);
        checkBounds(bytes);
      }
    }
    const bytes = clean();
    bytes[103] = 0x88;
    bytes.fill(255, 113, 121);
    expect(checkBounds(bytes).diagnostics.some(d => d.code === 'LARGE_INTEGER')).toBe(true);
    bytes[103] = 0;
    bytes.fill(255, 111, 113);
    expect(checkBounds(bytes).diagnostics.some(d => d.code === 'AMBIGUOUS_EXTENTS')).toBe(true);
  });
});

it('synchronizes OBU and dimension selections with file offsets', () => {
  const bytes = clean();
  const parsed = format.parse(bytes);
  const frame = flattenRegions(parsed.regions).find(r => r.name === 'Frame')!;
  const onSelect = vi.fn();
  const props = { bytes, parsed, onSelect, selection: { activeBytes: [293], regionId: null, hoverByte: null } };
  const lens = render(createElement(format.Lens, props));
  expect(lens.getByRole('button', { name: 'Frame · 115 B' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(lens.getByRole('button', { name: 'Frame · 115 B' }));
  expect(onSelect).toHaveBeenCalledWith({ regionId: frame.id, activeBytes: [285] });
  fireEvent.click(lens.getByRole('button', { name: /Select ispe/ }));
  expect(onSelect).toHaveBeenCalledWith({ regionId: 'box-177', activeBytes: [177] });
  lens.rerender(createElement(format.Lens, { ...props,
    selection: { regionId: 'box-177', activeBytes: [], hoverByte: null } }));
  expect(lens.getByRole('button', { name: /Select ispe/ }).getAttribute('aria-pressed')).toBe('true');
});
