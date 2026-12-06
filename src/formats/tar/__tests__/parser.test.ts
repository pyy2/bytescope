import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detectTar, parseTar } from '../parser';
import { samples } from '../sample';

const canonical = samples[0].build();
const encoder = new TextEncoder();

describe('USTAR headers and physical records', () => {
  it('requires the signature at 0x101, even for a .tar filename', () => {
    expect(format.extensions).toEqual(['tar']);
    expect(format.detect(canonical, 'download')).toBe(true);
    expect(detectTar(canonical.subarray(1), 'file.tar')).toBe(false);
    expect(detectTar(canonical.subarray(0, 262))).toBe(false);
    expect(detectTar(new Uint8Array(), 'file.tar')).toBe(false);
    const wrong = canonical.slice();
    wrong[262] = 88;
    expect(detectTar(wrong)).toBe(false);
  });

  it('maps the file, symlink, alignment and both end blocks on a nonzero-offset view', () => {
    const wrapped = new Uint8Array(canonical.length + 5);
    wrapped.set(canonical, 5);
    const result = format.parse(wrapped.subarray(5));
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['release/notes.txt', 0, 511], ['File data', 512, 517], ['Block padding', 518, 1023],
      ['release/latest', 1024, 1535], ['End marker', 1536, 2559],
    ]);
    expect(result.regions[0].fields?.map(f => [f.key, f.offset, f.length, f.value])).toEqual([
      ['Name', 0, 100, 'notes.txt'], ['Mode', 100, 8, '0644 · rw-r--r--'],
      ['UID', 108, 8, '512'], ['GID', 116, 8, '20'], ['Size', 124, 12, '6'],
      ['Mtime', 136, 12, '1704067200 · 2024-01-01T00:00:00.000Z'],
      ['Checksum', 148, 8, '6613 stored · 6613 computed'], ['Type', 156, 1, '0 · Regular file'],
      ['Link target', 157, 100, '—'], ['Magic', 257, 6, 'ustar'], ['Version', 263, 2, '00'],
      ['Owner', 265, 32, 'editor'], ['Group', 297, 32, 'staff'], ['Device major', 329, 8, '0'],
      ['Device minor', 337, 8, '0'], ['Prefix', 345, 155, 'release'], ['Reserved', 500, 12, 'Zero-filled'],
    ]);
    expect(result.regions[3].fields).toEqual(expect.arrayContaining([
      { key: 'Link target', offset: 1181, length: 100, value: 'notes.txt' },
      { key: 'Checksum', offset: 1172, length: 8, value: '7269 stored · 7269 computed' },
    ]));
    expect(result.bloat.map(b => b.bytes)).toEqual([512, 6, 506, 512, 1024]);
  });

  it('locates stale permissions, nonzero padding and post-terminator data independently', () => {
    const result = parseTar(samples[1].build());
    expect(result.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['checksum', 148, 155], ['dirty-padding', 520, 520], ['trailing-data', 2560, 3071],
    ]);
    expect(result.regions.at(-1)?.name).toBe('Trailing data');
    const padded = new Uint8Array(10240);
    padded.set(canonical);
    expect(parseTar(padded).diagnostics).toEqual([]);
    expect(parseTar(padded.subarray(0, 2561)).diagnostics[0].code).toBe('partial-block');
  });

  it('stops at an invalid or unrepresentable size without guessing the next header', () => {
    for (const [byte, code] of [[57, 'invalid-octal'], [191, 'numeric-range']] as const) {
      const bytes = canonical.slice();
      bytes[124] = byte;
      const result = parseTar(bytes);
      expect(result.diagnostics).toContainEqual(expect.objectContaining({ code, start: 124, end: 135 }));
      expect(result.regions[1]).toMatchObject({ name: 'Unparsed remainder', start: 512, end: 2559 });
    }
  });

  it('interprets binary sizes, negative times, special mode bits and old GNU header layout', () => {
    const bytes = canonical.slice();
    bytes.set(encoder.encode('ustar  \0'), 257);
    bytes.fill(0, 124, 136);
    bytes[124] = 128;
    bytes[135] = 6;
    bytes.fill(255, 136, 148);
    bytes.set(encoder.encode('0004644'), 100);
    expect(detectTar(bytes)).toBe(true);
    const { regions, diagnostics } = parseTar(bytes);
    expect(diagnostics.map(d => d.code)).toEqual(['checksum']);
    expect(regions[0].name).toBe('notes.txt');
    expect(regions[0].fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'Mtime', value: '-1 · 1969-12-31T23:59:59.000Z' }),
      expect.objectContaining({ key: 'Mode', value: '4644 · rwSr--r--' }),
    ]));
  });

  it('advances exactly one data block for a 512-byte file and none for a directory', () => {
    const bytes = canonical.slice();
    bytes.set(encoder.encode('00000001000'), 124);
    bytes.set(encoder.encode('5'), 1024 + 156);
    bytes.set(encoder.encode('00000001000'), 1024 + 124);
    expect(parseTar(bytes).regions.map(r => r.start)).toEqual([0, 512, 1024, 1536]);
  });

  it('distinguishes a historical signed checksum from a damaged header', () => {
    const bytes = canonical.slice();
    bytes[0] = 0xe9;
    bytes.set(encoder.encode((6480).toString(8).padStart(6, '0')), 148);
    expect(parseTar(bytes).diagnostics.map(d => d.code)).toEqual(['signed-checksum']);
  });

  it('bounds inspection of long streams of empty members and accounts for the remainder', () => {
    const link = canonical.subarray(1024, 1536);
    const bytes = new Uint8Array(4097 * 512);
    for (let offset = 0; offset < bytes.length; offset += 512) bytes.set(link, offset);
    const result = parseTar(bytes);
    expect(result.diagnostics.map(d => d.code)).toEqual(['entry-limit']);
    expect(result.regions.at(-1)).toMatchObject({ start: 4096 * 512, end: bytes.length - 1 });
  });

  it('accounts for every byte of every prefix, including a partial second terminator', () => {
    for (let n = 0; n <= canonical.length; n++) {
      const { regions, diagnostics } = parseTar(canonical.subarray(0, n));
      let end = -1;
      for (const r of regions) {
        if (r.start !== end + 1 || r.end < r.start || r.end >= n) throw Error(`Bad region at length ${n}`);
        end = r.end;
      }
      expect(end).toBe(n - 1);
      expect(diagnostics.length > 0).toBe(n < canonical.length);
      for (const d of diagnostics) {
        expect(n === 0 ? d.start === undefined && d.end === undefined :
          d.start! >= 0 && d.start! <= d.end! && d.end! < n).toBe(true);
      }
    }
  });

  it('uses a PAX member size once and stops on ambiguous PAX framing', () => {
    const bytes = new Uint8Array(1024 + canonical.length);
    bytes.set(canonical.subarray(0, 512));
    bytes[156] = 120; // Per-member extended header
    bytes.set(encoder.encode('00000000012'), 124);
    bytes.set(encoder.encode('10 size=6\n'), 512);
    bytes.set(canonical, 1024);
    bytes.set(encoder.encode('00000000000'), 1024 + 124);
    bytes[2048 + 156] = 48; // A second regular file, with size zero
    const result = parseTar(bytes);
    expect(result.regions.map(r => r.start)).toEqual([0, 512, 522, 1024, 1536, 1542, 2048, 2560]);
    expect(result.diagnostics.every(d => d.code === 'checksum')).toBe(true);
    bytes[512] = 57;
    const damaged = parseTar(bytes);
    expect(damaged.diagnostics).toContainEqual(expect.objectContaining({ code: 'invalid-pax', start: 512 }));
    expect(damaged.regions.at(-1)).toMatchObject({ name: 'Unparsed remainder', start: 1024 });
  });
});

describe('TAR lens selection', () => {
  it('selects the offending byte from a diagnostic marker', () => {
    const bytes = samples[1].build();
    const onSelect = vi.fn();
    const lens = render(createElement(format.Lens, {
      bytes, parsed: parseTar(bytes), onSelect,
      selection: { regionId: null, activeBytes: [], hoverByte: null },
    }));
    fireEvent.click(lens.getByRole('button', { name: /^Nonzero byte in member alignment padding/ }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'tar-518', activeBytes: [520] });
  });

  it('links block navigation, keyboard field selection and incoming byte offsets', () => {
    const bytes = new Uint8Array(512 * 12);
    bytes.set(canonical);
    const parsed = parseTar(bytes);
    const onSelect = vi.fn();
    const props = { bytes, parsed, onSelect, selection: { regionId: 'tar-1024', activeBytes: [1172], hoverByte: null } };
    const lens = render(createElement(format.Lens, props));
    const checksum = lens.getByRole('button', { name: /^Checksum ·/ });
    expect(checksum.getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(checksum, { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tar-1024', activeBytes: [1172, 1173, 1174, 1175, 1176, 1177, 1178, 1179] });
    fireEvent.click(lens.getByRole('button', { name: 'Next eight blocks' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tar-2560', activeBytes: [4096] });
    lens.rerender(createElement(format.Lens, { ...props, selection: { ...props.selection, regionId: 'tar-2560', activeBytes: [4096] } }));
    const block = lens.getByRole('button', { name: 'Record padding · bytes 4096–4607' });
    expect(block.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(block);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tar-2560', activeBytes: [4096] });
  });
});
