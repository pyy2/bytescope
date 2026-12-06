import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import { parseElf, type ElfData } from '../parser';
import { samples } from '../sample';

const clean = samples[0].build();
const result = parseElf(clean);
const regions = flattenRegions(result.regions);
const region = (id: string) => regions.find(r => r.id === id)!;
const shoff = 0x150;
afterEach(cleanup);

describe('ELF64', () => {
  it('requires complete magic regardless of filename', () => {
    expect(format.extensions).toEqual(['elf', 'so', 'o']);
    for (const name of [undefined, 'a.out', 'lib.so', 'main.o', 'sample.elf']) {
      expect(format.detect(clean.subarray(0, 4), name)).toBe(true);
      for (const bad of [clean.subarray(0, 3), [0, 97, 115, 109], [127, 69, 76, 0], [137, 80, 78, 71]]) {
        expect(format.detect(new Uint8Array(bad), name)).toBe(false);
      }
    }
  });

  it('decodes the header and separates table records, disk spans and zero-fill', () => {
    expect(result.diagnostics).toEqual([]);
    expect(region('header').fields).toEqual(expect.arrayContaining([
      { key: 'OS ABI', value: 'System V', offset: 7, length: 1 },
      { key: 'Machine', value: 'x86-64', offset: 18, length: 2 },
      { key: 'Entry point', value: '0x4000b0', offset: 24, length: 8 },
      { key: 'Section table', value: '0x150', offset: 40, length: 8 },
    ]));
    expect(region('ph-0')).toMatchObject({ name: 'PT_LOAD', start: 64, end: 119 });
    expect(region('ph-1').fields).toContainEqual({ key: 'Memory size', value: '72', offset: 160, length: 8 });
    expect(region('sh-1-bytes')).toMatchObject({ name: '.text bytes', start: 176, end: 184, category: 'code' });
    expect(region('sh-2-bytes')).toMatchObject({ name: '.rodata bytes', start: 192, end: 197 });
    expect(region('sh-4')).toMatchObject({ name: '.bss', start: 592, end: 655 });
    expect(region('sh-4-bytes')).toBeUndefined();
    expect((result.data as ElfData).entryOffset).toBe(176);
    expect(result.bloat.map(s => s.bytes)).toEqual([206, clean.length - 206]);
  });

  it('follows sh_link to resolve _start and preserves each symbol field span', () => {
    expect(region('sh-5-bytes')).toMatchObject({ name: '.symtab bytes', start: 216, end: 263 });
    expect(region('sh-5-sym-1')).toMatchObject({ name: '_start', start: 240, end: 263 });
    expect(region('sh-5-sym-1').fields).toEqual(expect.arrayContaining([
      { key: 'Binding / type', value: 'GLOBAL / FUNC', offset: 244, length: 1 },
      { key: 'Value', value: '0x4000b0', offset: 248, length: 8 },
    ]));
  });

  it('locates the conflicting load permissions, sizes and unmapped entry in the forensic sample', () => {
    const parsed = parseElf(samples[1].build());
    for (const [code, start, end] of [
      ['writable-code', 68, 71], ['range-outside-file', 72, 79], ['load-size', 104, 111], ['unmapped-entry', 24, 31],
    ]) expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code, start, end }));
    expect(parsed.regions.find(r => r.id === 'ph-0-bytes')?.end).toBe(clean.length - 1);
  });

  it('reads a big-endian ELF64 through a nonzero-offset view without rounding virtual addresses', () => {
    const bytes = new Uint8Array(140).subarray(7, 127);
    bytes.set([127, 69, 76, 70, 2, 2, 1]);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const address = 0xffffffffffff0000n;
    view.setUint16(16, 2);
    view.setUint16(18, 21);
    view.setUint32(20, 1);
    view.setBigUint64(24, address + 1n);
    view.setBigUint64(32, 64n);
    [64, 56, 1].forEach((value, i) => view.setUint16(52 + i * 2, value));
    view.setUint32(64, 1);
    view.setUint32(68, 5);
    view.setBigUint64(80, address);
    view.setBigUint64(96, 120n);
    view.setBigUint64(104, 128n);
    const parsed = parseElf(bytes);
    expect(parsed.data).toMatchObject({ entry: address + 1n, entryOffset: 1 });
    expect(parsed.summary).toContain('PowerPC64');
    expect(parsed.diagnostics).toEqual([]);
  });

  it('resolves extended counts and indices from section zero', () => {
    const bytes = clean.slice();
    const view = new DataView(bytes.buffer);
    view.setUint16(56, 0xffff, true);
    view.setUint16(60, 0, true);
    view.setUint16(62, 0xffff, true);
    view.setBigUint64(shoff + 32, 8n, true);
    view.setUint32(shoff + 40, 7, true);
    view.setUint32(shoff + 44, 2, true);
    const parsed = parseElf(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.id, r.name])).toEqual(result.regions.map(r => [r.id, r.name]));
  });

  it('bounds hostile 64-bit offsets, counts, strides and string references', () => {
    const bytes = clean.slice();
    const view = new DataView(bytes.buffer);
    view.setBigUint64(32, 2n ** 64n - 1n, true);
    view.setUint16(60, 0xff00, true);
    view.setUint32(shoff + 64, 0xffffffff, true);
    view.setUint32(shoff + 5 * 64 + 40, 1, true);
    view.setBigUint64(shoff + 5 * 64 + 56, 0n, true);
    expect(parseElf(bytes).diagnostics.map(d => d.code)).toEqual(expect.arrayContaining([
      'invalid-table', 'short-table', 'table-limit', 'string-offset', 'symbol-link', 'symbol-stride',
    ]));
  });

  it('keeps relocatable sections on the file axis before linking', () => {
    const bytes = clean.slice();
    const view = new DataView(bytes.buffer);
    view.setUint16(16, 1, true);
    view.setBigUint64(24, 0n, true);
    view.setBigUint64(32, 0n, true);
    view.setUint16(56, 0, true);
    for (let i = 1; i <= 4; i++) view.setBigUint64(shoff + i * 64 + 16, 0n, true);
    view.setBigUint64(0xf8, 0n, true);
    const parsed = parseElf(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect((parsed.data as ElfData).mappings.every(row => row.memorySize === 0n)).toBe(true);
    expect(parsed.regions.find(r => r.id === 'sh-1-bytes')?.start).toBe(176);
  });

  it.each(samples)('keeps regions, fields and diagnostics in bounds for every prefix of $fileName', sample => {
    const bytes = sample.build();
    for (let n = 0; n <= bytes.length; n++) {
      const parsed = parseElf(bytes.subarray(0, n));
      expect(flattenRegions(parsed.regions).every(r => r.start >= 0 && r.start <= r.end && r.end < n &&
        r.fields?.every(f => f.offset! >= r.start && f.offset! + f.length! <= r.end + 1) !== false)).toBe(true);
      if (n < bytes.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      expect(parsed.diagnostics.every(d => n ? d.start! >= 0 && d.end! >= d.start! && d.end! < n : d.start === undefined)).toBe(true);
    }
  });

  it('selects physical bytes from the map and reflects external section and symbol selections', () => {
    const onSelect = vi.fn();
    const lens = (regionId: string) => createElement(format.Lens, { bytes: clean, parsed: result, onSelect,
      selection: { regionId, activeBytes: [], hoverByte: null } });
    const ui = render(lens('header'));
    fireEvent.click(ui.getByRole('button', { name: '◆ Entry 0x4000b0' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'sh-1-bytes', activeBytes: [176] });
    ui.rerender(lens('sh-1-bytes'));
    expect(ui.getByRole('button', { name: '.text 0xb0–0xb8' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(ui.getByRole('button', { name: 'Virtual addresses' }));
    fireEvent.keyDown(ui.getByRole('button', { name: '.bss zero-fill · 64 bytes' }), { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'sh-4', activeBytes: [624] });
    ui.rerender(lens('sh-5-sym-1'));
    expect((ui.getByRole('combobox') as HTMLSelectElement).value).toBe('sh-5-sym-1');
  });
});
