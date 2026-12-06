import { inflateSync } from 'node:zlib';
import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import { format } from '../index';
import { parsePng, type PngData } from '../parser';
import { buildPngSample, buildPngForensicSample } from '../sample';

const clean = buildPngSample();
const forensic = buildPngForensicSample();
const codes = (bytes: Uint8Array) => parsePng(bytes).diagnostics.map(d => d.code);

describe('PNG framing and binary fields', () => {
  it('requires all eight magic bytes, regardless of filename', () => {
    expect(format.extensions).toEqual(['png']);
    expect(format.detect(clean.subarray(0, 8), 'pixel.bin')).toBe(true);
    for (let i = 0; i < 8; i++) {
      const damaged = clean.slice();
      damaged[i] ^= 1;
      expect(format.detect(damaged, 'pixel.PNG')).toBe(false);
      expect(format.detect(clean.subarray(0, i), 'pixel.png')).toBe(false);
    }
    expect(format.detect(Uint8Array.of(80, 75, 3, 4), 'archive.png')).toBe(false);
  });

  it('maps the canonical signature, seven IHDR fields, stream header and CRC words', () => {
    const framed = Uint8Array.from([255, ...clean, 255]).subarray(1, 1 + clean.length);
    const parsed = format.parse(framed, 'pixel.png');
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['Signature', 0, 7], ['IHDR', 8, 32], ['IDAT', 33, 57], ['IEND', 58, 69],
    ]);
    expect(parsed.data).toMatchObject({ width: 1, height: 1, channels: 4, idatBytes: 13 });
    const fields = parsed.regions[1].fields!.map(f => [f.key, f.value, f.offset, f.length]);
    expect(fields.slice(2)).toEqual([
      ['Type flags', 'critical · public · unsafe to copy', 12, 4],
      ['Width', '1', 16, 4], ['Height', '1', 20, 4], ['Bit depth', '8', 24, 1],
      ['Color type', '6 · Red / Green / Blue / Alpha', 25, 1], ['Compression', '0 · DEFLATE', 26, 1],
      ['Filter', '0 · Adaptive', 27, 1], ['Interlace', '0 · None', 28, 1], ['CRC32', '1F15C489 · verified', 29, 4],
    ]);
    expect(parsed.regions[2].fields).toContainEqual({ key: 'zlib CMF', value: 'Method 8 · window exponent 15', offset: 41, length: 1 });
    expect(parsed.regions[2].fields!.at(-1)?.value).toBe('734D3398 · verified');
    expect(parsed.regions[3].fields!.at(-1)?.value).toBe('AE426082 · verified');
    expect([...inflateSync(clean.subarray(41, 54))]).toEqual([0, 32, 128, 224, 255]);
  });

  it('maps the palette, international text, split IDAT header and forensic evidence', () => {
    const parsed = parsePng(forensic);
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['METADATA_LEAK', 65, 70], ['CRC_MISMATCH', 163, 166], ['TRAILING_POLYGLOT', 179, 200],
    ]);
    expect(parsed.diagnostics.at(-1)?.message).toContain('ZIP');
    expect(parsed.data).toMatchObject({ channelNames: ['Index'], idatBytes: 10 });
    expect(parsed.regions[2].fields).toContainEqual({ key: 'Palette', value: '4 RGB entries', offset: 41, length: 12 });
    const text = parsed.regions[4].fields!;
    expect(text.map(f => f.value)).toEqual([
      '25', 'iTXt', 'ancillary · public · safe to copy', 'Title', '0', '0', 'fr', 'Titre', 'Épreuve', expect.stringContaining('verified'),
    ]);
    expect(text.at(-2)).toMatchObject({ offset: 121, length: 8 });
    expect(parsed.regions[6].fields).toContainEqual({ key: 'zlib FLG', value: 'Level hint 2 · check bits 28', offset: 154, length: 1 });
    const stream = Uint8Array.from([forensic[141], ...forensic.subarray(154, 163)]);
    expect([...inflateSync(stream)]).toEqual([0, 0x1b]);
  });

  it('distinguishes unknown trailing bytes from an embedded file signature', () => {
    expect(codes(Uint8Array.from([...clean, 0, 0]))).toEqual(['TRAILING_DATA']);
    expect(codes(Uint8Array.from([...clean, 37, 80, 68, 70, 45]))).toEqual(['TRAILING_POLYGLOT']);
    const padded = parsePng(Uint8Array.from([...clean, 0, 0, 80, 75, 5, 6]));
    expect(padded.diagnostics[0].message).toContain('ZIP signature at byte 72');
  });

  it('diagnoses palette and stream ordering independently of CRCs', () => {
    const sections = (parsePng(forensic).data as PngData).chunks.map(c => forensic.subarray(c.start, c.end + 1));
    const [header, palette, text, , part1, part2, end] = sections;
    const scrambled = Buffer.concat([clean.subarray(0, 8), header, header, part1, palette, text, part2, end]);
    expect(codes(scrambled)).toEqual(expect.arrayContaining(['DUPLICATE_CHUNK', 'MISSING_PLTE', 'PLTE_ORDER', 'IDAT_ORDER']));
  });

  it.each([
    [19, 0, 'INVALID_DIMENSION'], [24, 2, 'INVALID_BIT_DEPTH'], [25, 5, 'INVALID_COLOR_TYPE'],
    [28, 2, 'IHDR_METHOD'], [42, 32, 'ZLIB_HEADER'],
  ] as const)('flags a damaged critical field at byte %i', (offset, value, code) => {
    const damaged = clean.slice();
    damaged[offset] = value;
    expect(codes(damaged)).toEqual(expect.arrayContaining([code, 'CRC_MISMATCH']));
  });

  it('keeps compressed iTXt opaque and flags a missing language delimiter', () => {
    const compressed = forensic.slice();
    compressed[110] = 1;
    expect(parsePng(compressed).regions[4].fields).toContainEqual({
      key: 'Compressed text', value: '8 compressed bytes', offset: 121, length: 8,
    });
    compressed.fill(65, 112, 129);
    expect(codes(compressed)).toContain('MALFORMED_TEXT');
  });

  it('decodes Latin-1 tEXt independently of iTXt UTF-8 validation', () => {
    const mixed = forensic.slice();
    mixed[72] = 0xe9;
    mixed[121] = 0xff;
    const parsed = parsePng(mixed);
    expect((parsed.data as PngData).chunks[2].text).toBe('éetouch@example.test');
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code: 'INVALID_UTF8', start: 121, end: 128 }));
  });

  it('retains a selectable remainder when an ancillary chunk flood reaches the inspection limit', () => {
    const section = forensic.subarray(57, 96);
    const flooded = Buffer.concat([clean.subarray(0, 33), ...Array<Uint8Array>(2100).fill(section), clean.subarray(33)]);
    const parsed = parsePng(flooded);
    expect(parsed.diagnostics.at(-1)?.code).toBe('CHUNK_LIMIT');
    expect(parsed.regions.at(-1)).toMatchObject({ id: 'remainder', start: 33 + 2047 * section.length, end: flooded.length - 1 });
  });

  it('bounds every region, field and diagnostic for every prefix of both samples', () => {
    for (const bytes of [clean, forensic]) {
      for (let length = 0; length <= bytes.length; length++) {
        const parsed = parsePng(bytes.subarray(0, length));
        for (const r of parsed.regions) {
          expect(r.start >= 0 && r.end >= r.start && r.end < length).toBe(true);
          for (const f of r.fields ?? []) {
            expect(f.offset! >= r.start && f.length! > 0 && f.offset! + f.length! <= r.end + 1).toBe(true);
          }
        }
        for (const d of parsed.diagnostics) {
          if (length) expect(d.start! >= 0 && d.end! >= d.start! && d.end! < length).toBe(true);
          else expect(d.start).toBeUndefined();
        }
        if (length >= 8) expect(parsed.bloat.reduce((total, s) => total + s.bytes, 0)).toBe(length);
      }
    }
  });

  it('retains available payload without mistaking it for CRC on truncation', () => {
    const huge = clean.slice();
    huge.fill(255, 33, 37);
    const parsed = parsePng(huge);
    expect(codes(huge)).toContain('CHUNK_LENGTH');
    expect((parsed.data as PngData).chunks[1]).toMatchObject({ dataLength: 29, crcValid: null, end: 69 });
    expect(codes(clean.subarray(0, -1))).toContain('MISSING_IEND');
  });

  it('links SVG controls and palette swatches to bytes and follows external selections', () => {
    const parsed = parsePng(forensic);
    const onSelect = vi.fn();
    const show = (regionId: string, activeBytes: number[]) => createElement(format.Lens, {
      parsed, bytes: forensic, selection: { regionId, activeBytes, hoverByte: null }, onSelect,
    });
    const ui = render(show('chunk-1', [45]));
    const swatch = ui.getByRole('button', { name: /Palette index 1 / });
    expect(swatch.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(swatch);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'chunk-1', activeBytes: [44, 45, 46] });
    fireEvent.keyDown(ui.getByRole('button', { name: /bits per sample · IHDR/ }), { key: ' ' });
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'chunk-0', activeBytes: [24] });
    ui.rerender(show('chunk-5', [164]));
    fireEvent.click(ui.getByRole('button', { name: 'Select IDAT CRC32', pressed: true }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'chunk-5', activeBytes: [163, 164, 165, 166] });
    ui.rerender(show('tail', [179]));
    expect(ui.getByRole('button', { name: /Trailing data at/, pressed: true })).toBeTruthy();
  });
});
