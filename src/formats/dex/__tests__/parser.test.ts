import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import { detectDex, parseDex, type DexData } from '../parser';
import { samples } from '../sample';

const clean = samples[0].build();
const cleanFile = parseDex(clean);
const regions = flattenRegions(cleanFile.regions);
const mutate = (at: number, value: number) => {
  const bytes = clean.slice();
  new DataView(bytes.buffer).setUint32(at, value, true);
  return parseDex(bytes);
};

it('requires all eight DEX 035 magic bytes regardless of extension', () => {
  expect(format.extensions).toEqual(['dex']);
  expect(detectDex(clean.subarray(0, 8), 'code.bin')).toBe(true);
  for (let i = 0; i < 8; i++) {
    const bytes = clean.slice();
    bytes[i] ^= 1;
    expect(detectDex(bytes, 'classes.dex')).toBe(false);
    expect(detectDex(clean.subarray(0, i))).toBe(false);
  }
  expect(format.detect(new TextEncoder().encode('SQLite format 3\0'), 'db.dex')).toBe(false);
});

it('resolves the five pools, parameter list and physical string data', () => {
  expect(cleanFile.diagnostics).toEqual([]);
  expect(cleanFile.regions.slice(1, 6).map(r => [r.start, r.end])).toEqual([
    [112, 135], [136, 147], [148, 159], [160, 167], [168, 175],
  ]);
  expect(cleanFile.regions[0].fields).toContainEqual({ key: 'Method IDs offset', offset: 92, length: 4, value: '168' });
  for (const [id, start, end, summary] of [
    ['section-0-1', 116, 119, 'LExample;'], ['string_data-185', 185, 195, 'LExample;'],
    ['section-1-1', 140, 143, 'LExample;'], ['section-2-0', 148, 159, '(I)V'],
    ['type_list-176', 176, 181, '(I)'], ['section-3-0', 160, 167, 'LExample;->count:I'],
    ['section-4-0', 168, 175, 'LExample;->run(I)V'], ['map', 216, 327, '9 section descriptors'],
  ] as const) expect(regions.find(r => r.id === id)).toMatchObject({ start, end, summary });
  expect(regions.find(r => r.id === 'section-4-0')?.fields).toEqual([
    { key: 'class_idx', value: 'LExample;', offset: 168, length: 2, target: 'section-1-1' },
    { key: 'proto_idx', value: '(I)V', offset: 170, length: 2, target: 'section-2-0' },
    { key: 'name_idx', value: 'run', offset: 172, length: 4, target: 'section-0-5' },
  ]);
});

it('reports independent directory, reference and integrity failures in the forensic sample', () => {
  expect(parseDex(samples[1].build()).diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
    ['ADLER32', 8, 11], ['SHA1', 12, 31], ['SECTION_RANGE', 88, 95],
    ['MAP_DIRECTORY', 284, 291], ['ID_INDEX', 164, 167],
  ]);
  expect(samples[0].build()).toEqual(clean);
});

it('checks both digest domains on a nonzero-offset view and isolates an appended overlay', () => {
  const backing = new Uint8Array(clean.length + 11);
  backing.set(clean, 7);
  const bytes = backing.subarray(7);
  const parsed = parseDex(bytes);
  expect(parsed.diagnostics.map(d => d.code)).toEqual(['FILE_SIZE', 'OVERLAY']);
  expect(parsed.regions.at(-1)).toMatchObject({ start: 328, end: 331, category: 'trailer' });
  const checks = (parsed.data as DexData).checks;
  expect(checks[0]).toMatchObject({ from: 12, stored: '2a17230c', computed: '2a17230c' });
  const sha = createHash('sha1').update(clean.subarray(32)).digest('hex');
  expect(checks[1]).toMatchObject({ from: 32, stored: sha, computed: sha });
  bytes[12] ^= 1;
  expect((parseDex(bytes).data as DexData).checks.map(c => c.computed === c.stored)).toEqual([false, false]);
  expect((parseDex(bytes).data as DexData).checks[1].computed).toBe(sha);
});

it.each([
  [60, 113, 'SECTION_RANGE', 56], [68, 112, 'SECTION_OVERLAP', 64], [52, 327, 'MAP_OFFSET', 52],
  [216, 0xffffffff, 'MAP_RANGE', 216], [112, 216, 'STRING_OFFSET', 112],
  [140, 0, 'TYPE_ORDER', 140],
  [156, 180, 'PARAMETERS_RANGE', 156], [136, 6, 'ID_INDEX', 136],
  [182, 0xffffffff, 'STRING_ULEB', 182], [156, 0xffffffff, 'PARAMETERS_RANGE', 156],
])('bounds the directory or reference at byte %i with value %i', (at, value, code, start) => {
  expect(mutate(Number(at), Number(value)).diagnostics).toContainEqual(expect.objectContaining({ code, start }));
});

it('reads reverse-endian ID words and packed halfwords at their original offsets', () => {
  const bytes = clean.slice();
  const swap = (at: number, width: number) => bytes.subarray(at, at + width).reverse();
  for (let at = 32; at < 160; at += 4) swap(at, 4);
  for (const at of [160, 162, 168, 170, 180]) swap(at, 2);
  for (const at of [164, 172, 176, 216]) swap(at, 4);
  for (let at = 220; at < bytes.length; at += 12) {
    swap(at, 2);
    swap(at + 4, 4);
    swap(at + 8, 4);
  }
  const parsed = parseDex(bytes);
  expect(parsed.diagnostics.map(d => d.code)).toEqual(['ADLER32', 'SHA1']);
  expect(parsed.regions[5].children?.[0].summary).toBe('LExample;->run(I)V');
});

it('decodes modified UTF-8 null and surrogate pairs and locates malformed sequences', () => {
  const bytes = clean.slice();
  bytes.set([3, 0xc0, 0x80, 0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80, 0], 185);
  const parse = () => parseDex(bytes);
  expect(parse().regions[1].children?.[1].summary).toBe('\0😀');
  bytes[185] = 4;
  expect(parse().diagnostics).toContainEqual(expect.objectContaining({ code: 'STRING_LENGTH', start: 185, end: 185 }));
  bytes[186] = 0xf0;
  expect(parse().diagnostics).toContainEqual(expect.objectContaining({ code: 'MUTF8', start: 186 }));
  bytes.fill(65, 211, 216);
  expect(parse().diagnostics).toContainEqual(expect.objectContaining({ code: 'STRING_TERMINATOR', start: 210, end: 215 }));
});

it('keeps regions, fields and diagnostics inside every prefix of both specimens', () => {
  for (const fixture of samples) {
    const bytes = fixture.build();
    for (let n = 0; n <= bytes.length; n++) {
      const parsed = parseDex(bytes.subarray(0, n));
      const valid = (a: number, b: number) => a >= 0 && a <= b && b < n;
      expect(flattenRegions(parsed.regions).every(r => valid(r.start, r.end) &&
        r.fields?.every(f => valid(f.offset!, f.offset! + f.length! - 1)) !== false)).toBe(true);
      expect(parsed.diagnostics.every(d => n ? valid(d.start!, d.end!) : d.start === undefined && d.end === undefined)).toBe(true);
      if (n < bytes.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
    }
  }
});

it('synchronizes SVG source fields, reference targets and header bytes with the hex selection', () => {
  const onSelect = vi.fn();
  const lens = (at: number) => createElement(format.Lens, { parsed: cleanFile, bytes: clean, onSelect,
    selection: { activeBytes: [at], regionId: null, hoverByte: null } });
  const ui = render(lens(170));
  const button = (name: string) => ui.getByRole('button', { name });
  expect(button('proto_idx source bytes').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(button('proto_idx source bytes'));
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'section-4-0', activeBytes: [170, 171] });
  fireEvent.keyDown(button('Follow proto_idx to Proto IDs [0]'), { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'section-2-0', activeBytes: [148] });
  ui.rerender(lens(156));
  fireEvent.click(button('Follow parameters_off to type_list'));
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'type_list-176', activeBytes: [176] });
  ui.rerender(lens(9));
  expect(button('Adler-32 coverage').getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(button('Adler-32 coverage'));
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'header', activeBytes: [8, 9, 10, 11] });
});
