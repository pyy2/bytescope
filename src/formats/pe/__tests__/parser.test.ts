import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detectPE, parsePE } from '../parser';
import { samples } from '../sample';

const clean = samples[0].build();
function patch(offset: number, value: number, width = 4) {
  const bytes = clean.slice();
  const view = new DataView(bytes.buffer);
  if (width === 2) view.setUint16(offset, value, true);
  else view.setUint32(offset, value, true);
  return bytes;
}

describe('PE images', () => {
  it('follows the NT signature regardless of extension and respects view boundaries', () => {
    const wrapped = new Uint8Array(clean.length + 10);
    wrapped.set(clean, 5);
    const window = wrapped.subarray(5, 5 + clean.length);
    expect(detectPE(window, 'unknown.bin')).toBe(true);
    expect(detectPE(samples[1].build(), 'partial.DLL')).toBe(true);
    expect(parsePE(window)).toEqual(parsePE(clean));
    for (const bytes of [new Uint8Array(), clean.subarray(0, 2), window.subarray(0, 131),
      patch(60, 0xffffffff), patch(60, 4), patch(128, 0x1004550), Uint8Array.of(0x50, 0x4b)]) {
      expect(detectPE(bytes, 'spoof.exe')).toBe(false);
    }
  });

  it('decodes the DOS, COFF and PE32 fields and locates the resource directory by RVA', () => {
    const parsed = parsePE(clean);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['dos', 0, 59], ['pointer', 60, 63], ['stub', 64, 127], ['signature', 128, 131],
      ['coff', 132, 151], ['optional', 152, 375], ['header-pad', 496, 511],
      ['record-0', 376, 415], ['section-0', 512, 1023], ['record-1', 416, 455],
      ['section-1', 1024, 1535], ['record-2', 456, 495], ['section-2', 1536, 2047],
    ]);
    const fields = parsed.regions.flatMap(r => r.fields ?? []);
    for (const [key, offset, length, value] of [
      ['Header paragraphs', 8, 2, '0x4'], ['e_lfanew', 60, 4, '0x80'],
      ['Printable text', 80, 30, 'This program requires Windows.'], ['Machine', 132, 2, 'x86'],
      ['Entry point RVA', 168, 4, '0x1000'], ['Image base', 180, 4, '0x400000'],
      ['Resources RVA', 264, 4, '0x3000'], ['Characteristics', 412, 4, '0x60000020 · R–X'],
      ['Resource type #1', 1552, 4, '10 · RT_RCDATA'],
    ]) {
      expect(fields).toContainEqual({ key, offset, length, value });
    }
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(clean.length);
    expect(parsed.data).toMatchObject({ entryRva: 4096, entryOffset: 512, entryRegion: 'section-0' });
  });

  it('decodes full-width PE32+ values and pinpoints both problems in the interrupted DLL', () => {
    const bytes = samples[1].build();
    const parsed = parsePE(bytes);
    expect(parsed.summary).toContain('PE32+ · x64 DLL');
    expect(parsed.regions.find(r => r.id === 'optional')?.fields).toContainEqual({
      key: 'Image base', offset: 176, length: 8, value: '0x180000000',
    });
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['writable-code', 428, 431], ['raw-short', 492, 495], ['resource-range', 280, 287],
    ]);
    new DataView(bytes.buffer).setBigUint64(224, 0x20000000000001n, true);
    expect(parsePE(bytes).regions.find(r => r.id === 'optional')?.fields).toContainEqual({
      key: 'Stack reserve', offset: 224, length: 8, value: '0x20000000000001',
    });
  });

  it.each([
    [60, 0xffffffff, 4, 'pointer'], [128, 0, 4, 'signature'], [152, 0x107, 2, 'magic'],
    [148, 2, 2, 'optional-short'], [134, 0xffff, 2, 'section-count'], [244, 0xffffffff, 4, 'directory-count'],
    [188, 3, 4, 'file-alignment'], [184, 32, 4, 'section-alignment'], [212, 100, 4, 'header-size'],
    [396, 0, 4, 'raw-overlap'], [436, 512, 4, 'section-overlap'], [428, 4096, 4, 'virtual-overlap'],
    [428, 0x1234, 4, 'rva-alignment'], [468, 0xffffffff, 4, 'image-range'], [168, 8192, 4, 'entry-permission'],
    [168, 0xf0000000, 4, 'entry-mapping'], [1550, 0xffff, 2, 'resource-count'],
  ] as const)('reports damage at field %i with value %i (%i bytes, %s)', (at, value, width, code) => {
    const parsed = parsePE(patch(at, value, width));
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code, start: code === 'resource-count' ? 1548 : at,
    }));
  });

  it('distinguishes zero-fill from disk bytes and honors declared directory capacity', () => {
    const zeroFill = patch(384, 0x900);
    new DataView(zeroFill.buffer).setUint32(168, 0x1300, true);
    expect(parsePE(zeroFill).diagnostics.map(d => d.code)).toContain('entry-mapping');
    const noResources = parsePE(patch(244, 2));
    expect(noResources.regions.find(r => r.id === 'section-2')?.fields).toBeUndefined();
    const certificate = patch(280, 2040);
    new DataView(certificate.buffer).setUint32(284, 16, true);
    expect(parsePE(certificate).diagnostics).toContainEqual(expect.objectContaining({ code: 'certificate-range', start: 280 }));
  });

  it.each(samples)('keeps every field, region and diagnostic within every prefix of $fileName', fixture => {
    const bytes = fixture.build();
    for (let n = 0; n <= bytes.length; n++) {
      const parsed = parsePE(bytes.subarray(0, n));
      expect(parsed.regions.every(r => r.start >= 0 && r.start <= r.end && r.end < n &&
        (r.fields ?? []).every(f => f.offset! >= r.start && f.length! > 0 && f.offset! + f.length! - 1 <= r.end))).toBe(true);
      expect(parsed.diagnostics.every(d => n === 0 ? d.start === undefined && d.end === undefined :
        d.start! >= 0 && d.start! <= d.end! && d.end! < n)).toBe(true);
      if (n < clean.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
    }
  });

  it('links SVG targets and decoded fields to hex selection, including a nonzero entry displacement', () => {
    const bytes = patch(168, 4098);
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const props = { bytes, parsed, onSelect, selection: { regionId: null, activeBytes: [], hoverByte: 60 } };
    const lens = render(createElement(format.Lens, props));
    expect(lens.getByRole('button', { name: 'e_lfanew' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lens.getByRole('button', { name: 'e_lfanew 0x80' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'pointer', activeBytes: [60, 61, 62, 63], hoverByte: null });
    fireEvent.keyDown(lens.getByRole('button', { name: '.rdata virtual range' }), { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'record-1', activeBytes: [428], hoverByte: null });
    fireEvent.click(lens.getByRole('button', { name: /Entry point · RVA/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'section-0', activeBytes: [514], hoverByte: null });
    lens.rerender(createElement(format.Lens, { ...props, selection: { regionId: 'coff', activeBytes: [515], hoverByte: 515 } }));
    expect(lens.getByRole('button', { name: '.text file bytes' }).getAttribute('aria-pressed')).toBe('true');
    lens.unmount();
  });
});
