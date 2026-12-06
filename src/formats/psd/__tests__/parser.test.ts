import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import { PsdLens } from '../Lens';
import { parsePsd, type PsdData } from '../parser';
import { psdSamples } from '../sample';

const proof = psdSamples[0].build;
const damaged = psdSamples[1].build;

describe('Adobe Photoshop PSD', () => {
  it('requires 8BPS and the PSD version regardless of extension', () => {
    expect(format.detect(proof(), 'print.bin')).toBe(true);
    expect(format.detect(proof().subarray(0, 6))).toBe(true);
    expect(format.detect(proof().subarray(0, 3), 'print.psd')).toBe(false);
    const psb = proof();
    psb[5] = 2;
    expect(format.detect(psb, 'large.psd')).toBe(false);
    expect(parsePsd(psb).diagnostics[0]).toMatchObject({ code: 'PSD_VERSION', start: 4, end: 5 });
    for (const foreign of ['%PDF', 'SQLite format 3', 'PK\x03\x04', '\x89PNG', '\x7fELF', '\0asm']) {
      expect(format.detect(Uint8Array.from(foreign, ch => ch.charCodeAt(0)), 'wrong.psd')).toBe(false);
    }
  });

  it('maps all five sections and decodes big-endian header and padded resources', () => {
    const parsed = parsePsd(proof());
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['header', 0, 25], ['color', 26, 29], ['resources', 30, 79],
      ['layers', 80, 409], ['image', 410, 507],
    ]);
    expect(parsed.regions[0].fields).toEqual(expect.arrayContaining([
      { key: 'Channels', value: '3', offset: 12, length: 2 },
      { key: 'Rows', value: '6', offset: 14, length: 4 },
      { key: 'Columns', value: '8', offset: 18, length: 4 },
      { key: 'Bit depth', value: '8', offset: 22, length: 2 },
      { key: 'Color mode', value: '3 · RGB', offset: 24, length: 2 },
    ]));
    const [resolution, copyright] = parsed.regions[2].children!;
    expect(resolution).toMatchObject({ start: 34, end: 61, name: 'ResolutionInfo' });
    expect(resolution.fields).toEqual(expect.arrayContaining([
      { key: 'Resource ID', value: '0x03ED', offset: 38, length: 2 },
      { key: 'Horizontal resolution', value: '300 ppi', offset: 46, length: 4 },
      { key: 'Vertical resolution', value: '300 ppi', offset: 54, length: 4 },
    ]));
    expect(copyright).toMatchObject({ start: 62, end: 79, name: 'Copyright flag' });
    expect(copyright.fields).toContainEqual({ key: 'Name', value: 'Proof', offset: 68, length: 6 });
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(508);
  });

  it('separates layer descriptors, planes, global mask, and composite scan lines', () => {
    const parsed = parsePsd(proof());
    const data = parsed.data as PsdData;
    expect(data.layers.map(l => [l.name, l.left, l.top, l.right, l.bottom])).toEqual([
      ['Lagoon', 0, 0, 8, 6], ['Signal', 2, 1, 6, 3],
    ]);
    expect(parsed.regions[3].children?.map(r => [r.start, r.end])).toEqual([
      [90, 157], [158, 225], [226, 275], [276, 325], [326, 375],
      [376, 385], [386, 395], [396, 405], [406, 409],
    ]);
    expect(parsed.regions[3].children?.[0].fields).toContainEqual({
      key: 'Blend mode', value: 'norm', offset: 130, length: 4,
    });
    expect(parsed.regions[4].fields).toContainEqual({
      key: 'Compression', value: 'RLE (PackBits)', offset: 410, length: 2,
    });
    expect(parsed.regions[4].children?.map(r => [r.id, r.start, r.end])).toEqual([
      ['rle-lengths', 412, 447], ['pixels', 448, 507],
    ]);
  });

  it('reports the damaged resource length, resumes at the layers, and detects missing image bytes', () => {
    const parsed = parsePsd(damaged());
    expect(parsed.diagnostics).toMatchObject([
      { code: 'PSD_TRUNCATED', start: 42, end: 45, message: expect.stringContaining('Resource payload') },
      { code: 'PSD_IMAGE_SIZE', start: 502, end: 502, message: expect.stringContaining('60 bytes; found 55') },
    ]);
    expect((parsed.data as PsdData).layers.map(l => l.name)).toEqual(['Lagoon', 'Signal']);
  });

  it('keeps regions, fields, and diagnostics in bounds for every truncated subview', () => {
    const storage = new Uint8Array(11 + proof().length);
    storage.set(proof(), 11);
    for (let n = 0; n <= storage.length - 11; n++) {
      const parsed = parsePsd(storage.subarray(11, 11 + n));
      if (n < 508) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      for (const r of flattenRegions(parsed.regions)) {
        expect(r.start >= 0 && r.start <= r.end && r.end < n).toBe(true);
        for (const f of r.fields ?? []) {
          expect(f.offset! >= r.start && f.offset! + f.length! - 1 <= r.end).toBe(true);
        }
      }
      for (const d of parsed.diagnostics) {
        if (n) expect(d.start! >= 0 && d.start! <= d.end! && d.end! < n).toBe(true);
        else expect(d.start).toBeUndefined();
      }
    }
  });

  it('reads planar indexed palettes and identifies trailing raw pixels', () => {
    const bytes = new Uint8Array(26 + 4 + 768 + 4 + 4 + 2 + 48 + 1);
    bytes.set(proof().subarray(0, 26));
    const view = new DataView(bytes.buffer);
    view.setUint16(12, 1);
    view.setUint16(24, 2);
    view.setUint32(26, 768);
    const parsed = parsePsd(bytes);
    expect(parsed.regions[1].children?.map(r => [r.name, r.start, r.end])).toEqual([
      ['Red', 30, 285], ['Green', 286, 541], ['Blue', 542, 797],
    ]);
    expect(parsed.diagnostics).toMatchObject([{ code: 'PSD_TRAILING', start: 856, end: 856 }]);
  });

  it('reads bitmap rows with byte-aligned pitch and recognizes both ZIP methods', () => {
    const bytes = new Uint8Array(42);
    bytes.set(proof().subarray(0, 26));
    const view = new DataView(bytes.buffer);
    view.setUint16(12, 1);
    view.setUint32(14, 2);
    view.setUint32(18, 3);
    view.setUint16(22, 1);
    view.setUint16(24, 0);
    expect(parsePsd(bytes).diagnostics).toEqual([]);
    for (const [i, name] of ['ZIP', 'ZIP with prediction'].entries()) {
      view.setUint16(38, i + 2);
      expect((parsePsd(bytes).data as PsdData).compression).toBe(name);
    }
    view.setUint16(38, 4);
    expect(parsePsd(bytes).diagnostics).toMatchObject([{ code: 'PSD_COMPRESSION', start: 38, end: 39 }]);
  });

  it('decodes the mask rectangle inside a layer without shifting subsequent records', () => {
    const original = proof();
    // Insert a 20-byte layer mask after the first record's mask length.
    const bytes = new Uint8Array(original.length + 20);
    bytes.set(original.subarray(0, 146));
    bytes.set(original.subarray(146), 166);
    const view = new DataView(bytes.buffer);
    for (const at of [80, 84, 138, 142]) view.setUint32(at, view.getUint32(at) + 20);
    view.setInt32(146, -1);
    view.setInt32(154, 6);
    view.setInt32(158, 8);
    bytes[162] = 255;
    const parsed = parsePsd(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const mask = parsed.regions[3].children![0].children![0];
    expect(mask).toMatchObject({ name: 'Layer mask', start: 142, end: 165 });
    expect(mask.fields).toContainEqual({ key: 'Top', value: '-1', offset: 146, length: 4 });
    expect(mask.fields).toContainEqual({ key: 'Default color', value: '255', offset: 162, length: 1 });
    expect((parsed.data as PsdData).layers[1].name).toBe('Signal');
  });

  it('bounds channel lengths and counts within layer info', () => {
    const bytes = proof();
    const view = new DataView(bytes.buffer);
    view.setInt16(88, -2);
    expect(parsePsd(bytes).regions[3].summary).toContain('merged transparency');
    view.setUint32(110, 0xffffffff);
    expect(parsePsd(bytes).diagnostics).toMatchObject([{ code: 'PSD_TRUNCATED', start: 110, end: 113 }]);
    view.setUint16(88, 0x7fff);
    expect(parsePsd(bytes).diagnostics[0].code).toBe('PSD_INSPECTION_LIMIT');
  });

  it('links canvas selection to a record and hex selection back to a decoded field', () => {
    const bytes = proof();
    const props = { bytes, parsed: parsePsd(bytes), onSelect: vi.fn() };
    const view = render(createElement(PsdLens, {
      ...props, selection: { regionId: null, activeBytes: [], hoverByte: null },
    }));
    fireEvent.click(view.getByText('Signal · (2, 1) to (6, 3)').parentElement!);
    expect(props.onSelect).toHaveBeenCalledWith({ regionId: 'layer-158', activeBytes: [158], hoverByte: 158 });

    view.rerender(createElement(PsdLens, {
      ...props, selection: { regionId: 'res-34', activeBytes: [47], hoverByte: 47 },
    }));
    expect(view.getByRole('button', { name: 'Resources' }).getAttribute('aria-pressed')).toBe('true');
    const horizontal = view.getByRole('button', { name: 'Horizontal resolution 300 ppi' });
    expect(horizontal.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(horizontal);
    expect(props.onSelect).toHaveBeenLastCalledWith({
      regionId: 'res-34', activeBytes: [46, 47, 48, 49], hoverByte: 46,
    });
  });
});
