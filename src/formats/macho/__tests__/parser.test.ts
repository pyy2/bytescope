import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';

const { parse, detect, samples } = format;
const thin = samples[0].build;
const fat = samples[2].build;

describe('Mach-O detection', () => {
  it('requires the thin signature or a framed universal directory', () => {
    for (const sample of samples) expect(detect(sample.build(), 'unknown')).toBe(true);
    for (const prefix of [[], [0xcf, 0xfa, 0xed], [0xfe, 0xed, 0xfa, 0xcf], [0x7f, 69, 76, 70],
      [0xca, 0xfe, 0xba, 0xbe], [0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 0]]) {
      expect(detect(Uint8Array.from(prefix), 'wrong.dylib')).toBe(false);
    }
    const java = new Uint8Array(2000);
    java.set([0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61, 0, 13]);
    expect(detect(java, 'Main.class')).toBe(false);
    expect(detect(fat().subarray(0, 47))).toBe(false);
  });
});

describe('Mach-O structures', () => {
  it('ties header, command, section and library fields to exact file bytes', () => {
    const result = parse(thin());
    expect(result.diagnostics).toEqual([]);
    expect(flattenRegions(result.regions).map(r => [r.name, r.start, r.end])).toEqual([
      ['arm64 header', 0, 31], ['LC_SEGMENT_64', 32, 183], ['__text', 104, 183],
      ['LC_LOAD_DYLIB', 184, 239], ['__text', 240, 247], ['Slice data', 240, 255],
    ]);
    const [header, segment, library] = result.regions;
    expect(header.fields).toContainEqual({ key: 'Flags', value: '0x85 NOUNDEFS DYLDLINK TWOLEVEL', offset: 24, length: 4 });
    expect(segment.fields).toContainEqual({ key: 'VM address', value: '0x100000000', offset: 56, length: 8 });
    expect(segment.fields).toContainEqual({ key: 'Initial protection', value: 'r-x', offset: 92, length: 4 });
    expect(segment.children![0].fields).toContainEqual({ key: 'VM address', value: '0x1000000f0', offset: 136, length: 8 });
    expect(library.fields).toContainEqual({ key: 'Current version', value: '1353.1.0', offset: 200, length: 4 });
    expect(library.fields).toContainEqual({ key: 'Compatibility version', value: '1.0.0', offset: 204, length: 4 });
    expect(library.fields).toContainEqual({ key: 'Install name', value: '/usr/lib/libSystem.B.dylib', offset: 208, length: 27 });
    expect(result.bloat.reduce((total, s) => total + s.bytes, 0)).toBe(256);
  });

  it('rebases sections and commands inside each big-endian slice descriptor and respects subarray views', () => {
    const storage = new Uint8Array(800);
    storage.set(fat(), 17);
    const bytes = storage.subarray(17, 785);
    expect(detect(bytes)).toBe(true);
    const result = parse(bytes);
    expect(result.diagnostics).toEqual([]);
    const regions = flattenRegions(result.regions);
    expect(regions.find(r => r.start === 28)?.fields).toContainEqual({ key: 'CPU subtype', value: '0x3', offset: 32, length: 4 });
    expect(regions.filter(r => r.category === 'code').map(r => [r.start, r.end])).toEqual([[496, 503], [752, 754]]);
    expect(regions.find(r => r.start === 696)?.fields).toContainEqual({
      key: 'Install name', value: '/usr/lib/libSystem.B.dylib', offset: 720, length: 27,
    });
  });

  it('preserves addresses above the safe integer range and treats zerofill as VM-only', () => {
    const bytes = thin();
    const view = new DataView(bytes.buffer);
    view.setBigUint64(56, 0x20000000000001n, true);
    view.setBigUint64(136, 0x200000000000f1n, true);
    view.setUint32(152, 0, true);
    view.setUint32(168, 1, true);
    const result = parse(bytes);
    expect(result.diagnostics).toEqual([]);
    expect(result.regions[1].fields).toContainEqual({ key: 'VM address', value: '0x20000000000001', offset: 56, length: 8 });
    expect(result.regions[3].children).toEqual([]);
  });
});

describe('Mach-O forensics', () => {
  it('locates nonzero alignment padding and counts directory bytes exactly once', () => {
    const bytes = fat();
    bytes[98] = 1;
    const result = parse(bytes);
    expect(result.diagnostics).toMatchObject([{ code: 'fat-padding', severity: 'warning', start: 98, end: 98 }]);
    expect(result.bloat.reduce((sum, item) => sum + item.bytes, 0)).toBe(bytes.length);
  });

  it('retains the intact slice when the second slice is clipped', () => {
    const result = parse(samples[1].build());
    expect(result.diagnostics).toMatchObject([{ code: 'slice-range', start: 36, end: 43 }]);
    expect(result.regions.find(r => r.start === 440)?.summary).toBe('/usr/lib/libSystem.B.dylib');
  });

  it.each([
    [4, 0xffffffff, 'fat-count', 4], [36, 256, 'slice-range', 36], [44, 16, 'alignment', 44],
    [8, 7, 'cpu-mismatch', 260], [12, 2, 'subtype-mismatch', 264],
  ] as const)('reports a damaged FAT word at %i', (at, value, code, start) => {
    const bytes = fat();
    new DataView(bytes.buffer).setUint32(at, value);
    expect(parse(bytes).diagnostics).toContainEqual(expect.objectContaining({ code, start }));
  });

  it.each([
    [16, 0xffffffff, 'command-count', 16], [16, 1, 'command-span', 184], [20, 500, 'command-table', 20],
    [36, 9, 'command-size', 36], [36, 8, 'short-command', 36], [96, 0xffffffff, 'sections', 96],
    [92, 7, 'writable-code', 92], [80, 257, 'segment-range', 72], [152, 250, 'section-range', 152],
    [192, 8, 'dylib-path', 192], [192, 56, 'dylib-path', 192],
  ] as const)('checks a modified little-endian word at %i (%s)', (at, value, code, start) => {
    const bytes = thin();
    new DataView(bytes.buffer).setUint32(at, value, true);
    expect(parse(bytes).diagnostics).toContainEqual(expect.objectContaining({ code, start }));
  });

  it('stops the library path at the command boundary', () => {
    const bytes = thin();
    bytes.fill(65, 208, 240);
    expect(parse(bytes).diagnostics).toMatchObject([{ code: 'dylib-path', start: 208, end: 239 }]);
  });

  it('keeps nested regions, decoded fields and diagnostics inside every sample prefix', () => {
    for (const sample of samples) {
      const bytes = sample.build();
      for (let n = 0; n <= bytes.length; n++) {
        const result = parse(bytes.subarray(0, n));
        const regions = flattenRegions(result.regions);
        expect(new Set(regions.map(r => r.id)).size).toBe(regions.length);
        expect(regions.every(r => r.start >= 0 && r.start <= r.end && r.end < n &&
          r.fields?.every(f => f.offset! >= r.start && f.offset! + f.length! - 1 <= r.end) !== false)).toBe(true);
        expect(result.diagnostics.every(d => n === 0 ? d.start === undefined :
          d.start! >= 0 && d.start! <= d.end! && d.end! < n)).toBe(true);
      }
    }
  });
});

it('links diagram clicks to bytes and follows an external Intel section selection', () => {
  const bytes = fat();
  const parsed = parse(bytes);
  const onSelect = vi.fn();
  const selection = { regionId: null, activeBytes: [], hoverByte: null };
  const props = { bytes, parsed, onSelect, selection };
  const ui = render(createElement(format.Lens, props));
  fireEvent.click(ui.getByRole('button', { name: /^VM address/ }));
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ regionId: 'macho-metadata-288', activeBytes: [312] }));
  fireEvent.click(ui.getByRole('button', { name: 'LC_LOAD_DYLIB at 0x01B8' }));
  expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ regionId: 'macho-metadata-440', activeBytes: [440] }));
  ui.rerender(createElement(format.Lens, { ...props, selection: { ...selection, activeBytes: [753] } }));
  expect(ui.getByRole('heading', { name: 'x86_64 load command map' })).toBeTruthy();
  const target = ui.getByRole('button', { name: '__text at 0x02F0', pressed: true });
  fireEvent.keyDown(target, { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({ activeBytes: [752] }));
});
