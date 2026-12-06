import { createElement } from 'react';
import { inflateRawSync } from 'node:zlib';
import { cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { ZipLens } from '../Lens';
import { detectZip, parseZip, type ZipData } from '../parser';
import { samples } from '../sample';

afterEach(cleanup);
const clean = samples[0].build;
const footer = 251;
const second = 185;
const codes = (bytes: Uint8Array) => parseZip(bytes).diagnostics.map(d => d.code);

describe('signature and archive framing', () => {
  it('matches local magic, an empty ZIP and rebased pointers regardless of extension', () => {
    expect(format.extensions).toEqual(['zip', 'jar', 'docx']);
    for (const fixture of samples) expect(detectZip(fixture.build(), 'unknown.bin')).toBe(true);
    const empty = new Uint8Array(22);
    empty.set([80, 75, 5, 6]);
    expect(detectZip(empty)).toBe(true);
    expect(parseZip(empty).diagnostics).toEqual([]);
    expect(detectZip(clean().subarray(0, 4))).toBe(true);
  });

  it('rejects a filename alone, partial magic and incidental EOCD bytes', () => {
    for (const bytes of [[], [80, 75, 3], [0x7f, 69, 76, 70],
      [37, 80, 68, 70, 80, 75, 5, 6, ...Array(18).fill(0)]])
      expect(detectZip(Uint8Array.from(bytes), 'renamed.docx')).toBe(false);
  });

  it('keeps the indexed footer when a second EOCD signature appears in its comment', () => {
    const bytes = new Uint8Array(footer + 44);
    bytes.set(clean().subarray(0, footer + 22));
    bytes[footer + 20] = 22;
    bytes.set([80, 75, 5, 6], footer + 22);
    expect(parseZip(bytes).regions.at(-1)?.start).toBe(footer);
    expect(codes(bytes)).toEqual([]);
  });
});

it('decodes both member chains, inclusive field ranges, timestamps and comments', () => {
  const bytes = clean();
  const parsed = format.parse(bytes, 'notes.zip');
  expect(parsed.diagnostics).toEqual([]);
  expect(parsed.regions.map(r => [r.start, r.end])).toEqual([
    [0, 37], [38, 48], [49, 87], [88, 114], [115, 130], [131, 184], [185, 250], [251, 283],
  ]);
  const { members } = parsed.data as ZipData;
  expect(members[1]).toMatchObject({ name: 'café.log', packed: 27, expanded: 132, method: 'DEFLATE' });
  expect(members[1].local?.fields).toEqual(expect.arrayContaining([
    { key: 'Flags', value: '0x0808 · descriptor · UTF-8', offset: 55, length: 2 },
    { key: 'DOS modified', value: '2025-04-03 12:34:56', offset: 59, length: 4 },
  ]));
  expect(members[1].directory?.fields).toEqual(expect.arrayContaining([
    { key: 'CRC-32', value: '0x64E94697', offset: 201, length: 4 },
    { key: 'Local offset', value: '49', offset: 227, length: 4 },
    { key: 'File comment', value: 'session log', offset: 240, length: 11 },
  ]));
  expect(parsed.regions.at(-1)?.fields?.at(-1)).toEqual({
    key: 'Archive comment', value: 'Field notes', offset: 273, length: 11,
  });
  expect(inflateRawSync(bytes.subarray(88, 115)).toString()).toBe('ByteScope archive log\n'.repeat(6));
  expect(parsed.bloat.reduce((n, slice) => n + slice.bytes, 0)).toBe(bytes.length);
});

it('maps both wrappers and diagnoses the suspect size and descriptor at their source', () => {
  const bytes = samples[1].build();
  const ranges = parseZip(bytes).diagnostics.map(d => [d.code, d.start, d.end]);
  expect(ranges).toEqual(expect.arrayContaining([
    ['prefix', 0, 8], ['suffix', 293, 298], ['compression-ratio', 214, 221], ['descriptor-mismatch', 128, 139],
  ]));
  const view = new DataView(bytes.buffer);
  for (const p of [9 + 131 + 42, 9 + second + 42, 9 + footer + 16])
    view.setUint32(p, view.getUint32(p, true) + 9, true);
  expect(parseZip(bytes).diagnostics.map(d => [d.code, d.start, d.end])).toEqual(ranges);
});

it('reads an unsigned descriptor using directory sizes', () => {
  const bytes = clean();
  const unsigned = Uint8Array.from([...bytes.subarray(0, 115), ...bytes.subarray(119)]);
  new DataView(unsigned.buffer).setUint32(footer - 4 + 16, 127, true);
  expect(codes(unsigned)).toEqual([]);
  expect(parseZip(unsigned).regions[4]).toMatchObject({ start: 115, end: 126, category: 'metadata' });
});

it.each([
  [second + 42, 0, 'local-offset'], [second + 42, 0xffffffff, 'zip64'],
  [131 + 20, 0xffff, 'entry-length'], [14, 0, 'size-crc-mismatch'],
  [footer + 16, 500, 'directory-layout'], [footer + 4, 1, 'multipart'],
])('reports inconsistent field at %i', (at, value, code) => {
  const bytes = clean();
  new DataView(bytes.buffer).setUint32(at, value, true);
  expect(codes(bytes)).toContain(code);
});

it('recovers local records before the footer and respects subarray boundaries', () => {
  const bytes = samples[1].build().subarray(9, 9 + 115);
  const parsed = parseZip(bytes);
  expect(parsed.regions.map(r => r.category)).toEqual(['header', 'payload', 'header']);
  expect(parsed.diagnostics.map(d => d.code)).toEqual(['missing-eocd']);
});

it('bounds regions, fields and diagnostics for every prefix of both specimens', () => {
  for (const sample of samples) {
    const bytes = sample.build();
    for (let size = 0; size <= bytes.length; size++) {
      const parsed = parseZip(bytes.subarray(0, size));
      let last = -1;
      for (const r of parsed.regions) {
        expect(last < r.start && r.start <= r.end && r.end < size).toBe(true);
        expect(r.fields?.every(f => f.offset! >= r.start && f.offset! + f.length! <= r.end + 1) ?? true).toBe(true);
        last = r.end;
      }
      for (const d of parsed.diagnostics) {
        expect(size ? d.start! >= 0 && d.start! <= d.end! && d.end! < size : d.start === undefined).toBe(true);
      }
    }
  }
});

it('synchronizes the member diagram with byte selection, keyboard activation and member choice', () => {
  const bytes = clean();
  const onSelect = vi.fn();
  const ui = render(createElement(ZipLens, {
    parsed: parseZip(bytes), bytes, onSelect, selection: { regionId: null, activeBytes: [100], hoverByte: null },
  }));
  const links = within(ui.getByLabelText('Selected member record links'));
  expect(links.getByRole('button', { name: 'café.log' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.keyDown(links.getByRole('button', { name: 'Directory · café.log' }), { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'index-185', activeBytes: [185] });
  const run = ui.getByRole('button', { name: /Local records ·/ });
  vi.spyOn(run, 'getBoundingClientRect').mockReturnValue({
    left: 0, right: 131, top: 0, bottom: 25, x: 0, y: 0, width: 131, height: 25, toJSON: () => ({}),
  });
  fireEvent.click(run, { clientX: 116 });
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'metadata-115', activeBytes: [116] });
  fireEvent.change(ui.getByRole('combobox'), { target: { value: '0' } });
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'index-131', activeBytes: [131] });
});
