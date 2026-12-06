import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detectOgg, parseOgg } from '../parser';
import { oggSamples } from '../sample';

describe('Ogg container', () => {
  it('detects only the OggS capture pattern at byte zero', () => {
    expect(format.extensions).toEqual(['ogg', 'oga', 'ogv']);
    expect(format.detect(Uint8Array.of(0x4f, 0x67, 0x67, 0x53), 'unknown.bin')).toBe(true);
    for (const sample of oggSamples) expect(detectOgg(sample.build())).toBe(true);
    for (const signature of ['', 'Ogg', 'oggs', 'xOggS', 'SQLite format 3', '%PDF', 'PK', '\x7fELF', '\x00asm']) {
      expect(detectOgg(new TextEncoder().encode(signature), 'misnamed.ogv')).toBe(false);
    }
    expect(detectOgg(Uint8Array.of(0x89, 0x50, 0x4e, 0x47), 'misnamed.ogg')).toBe(false);
  });

  it('maps exact header fields, laces and payloads from an offset view', () => {
    const clean = oggSamples[0].build();
    const storage = new Uint8Array(clean.length + 19).fill(0xff);
    storage.set(clean, 11);
    const bytes = storage.subarray(11, 11 + clean.length);
    const parsed = parseOgg(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data.streamCount).toBe(1);
    expect(parsed.regions.map(r => [r.start, r.end])).toEqual([
      [0, 26], [27, 27], [28, 46],
      [47, 73], [74, 74], [75, 99],
      [100, 126], [127, 128], [129, 134],
    ]);
    expect(parsed.data.pages.map(p => [p.flags, p.sequence, p.granule, p.crcStatus])).toEqual([
      [2, 0, '0', 'verified'], [0, 1, '0', 'verified'], [4, 2, '1920', 'verified'],
    ]);
    const last = parsed.data.pages[2];
    expect(last.header.fields?.map(f => [f.key, f.value, f.offset, f.length])).toEqual([
      ['Capture', 'OggS', 100, 4], ['Version', '0', 104, 1], ['Flags', 'EOS', 105, 1],
      ['Granule position', '1920', 106, 8], ['Stream serial', '0xA1B2C3D4', 114, 4],
      ['Page sequence', '2', 118, 4], ['CRC', '0x9DD0490B', 122, 4], ['Segments', '2', 126, 1],
    ]);
    expect(Array.from(last.laces)).toEqual([3, 3]);
    expect(last.laces.buffer).toBe(storage.buffer);
    expect(bytes).toEqual(clean);
  });

  it('tracks interleaved streams and locates the two independent forensic faults', () => {
    const parsed = parseOgg(oggSamples[1].build());
    expect(parsed.data.streamCount).toBe(2);
    expect(parsed.data.pages.map(p => p.streamIndex)).toEqual([0, 1, 0, 1, 0, 1, 0]);
    const start = parsed.data.pages[2];
    const end = parsed.data.pages[4];
    expect([start.laces[0], start.granule]).toEqual([255, '-1']);
    expect([end.laces[0], end.flags, end.body]).toEqual([0, 1, undefined]);
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['CRC_MISMATCH', 480, 483], ['SEQUENCE_GAP', 507, 510],
    ]);
  });

  it.each(oggSamples)('keeps bounds valid for every prefix of $name', sample => {
    const full = sample.build();
    for (let size = 0; size <= full.length; size++) {
      const parsed = parseOgg(full.subarray(0, size));
      if (size < full.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      let next = 0;
      for (const region of parsed.regions) {
        expect(region.start).toBe(next);
        expect(region.end).toBeGreaterThanOrEqual(region.start);
        expect(region.end).toBeLessThan(size);
        next = region.end + 1;
      }
      expect(next).toBe(size);
      expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(size);
      for (const diagnostic of parsed.diagnostics) {
        if (size === 0) expect(diagnostic.start).toBeUndefined();
        else {
          expect(diagnostic.start).toBeGreaterThanOrEqual(0);
          expect(diagnostic.end).toBeGreaterThanOrEqual(diagnostic.start!);
          expect(diagnostic.end).toBeLessThan(size);
        }
      }
    }
  });

  it('distinguishes incomplete tables from incomplete bodies without verifying a partial CRC', () => {
    const bytes = oggSamples[0].build();
    const table = parseOgg(bytes.subarray(0, 128));
    expect(table.diagnostics).toMatchObject([{ code: 'TRUNCATED_LACING', start: 126, end: 127 }]);
    expect(table.data.pages[2].body).toBeUndefined();
    const body = parseOgg(bytes.subarray(0, 131));
    expect(body.diagnostics).toMatchObject([{ code: 'TRUNCATED_BODY', start: 127, end: 128 }]);
    expect(body.data.pages[2].crcStatus).toBe('incomplete');
    expect(body.data.pages[2].body).toMatchObject({ start: 129, end: 130 });
  });

  it('reads granules above the safe integer range without rounding', () => {
    const bytes = oggSamples[0].build();
    new DataView(bytes.buffer).setBigInt64(106, 9_007_199_254_740_993n, true);
    expect(parseOgg(bytes).data.pages[2].granule).toBe('9007199254740993');
  });

  it('diagnoses unknown framing, broken flags and a missing continuation', () => {
    const bytes = oggSamples[1].build();
    bytes[435] = 0x80;
    expect(parseOgg(bytes).diagnostics.map(d => d.code)).toEqual(expect.arrayContaining([
      'CONTINUATION_MISMATCH', 'RESERVED_FLAGS',
    ]));
    bytes[4] = 1;
    expect(parseOgg(bytes).diagnostics).toMatchObject([{ code: 'UNSUPPORTED_VERSION', start: 4, end: 4 }]);
    bytes[0] = 0;
    expect(parseOgg(bytes).diagnostics[0].code).toBe('MISSING_CAPTURE');
  });

  it('links timeline, header, lacing and payload controls to hex selections', () => {
    const bytes = oggSamples[0].build();
    const parsed = parseOgg(bytes);
    const onSelect = vi.fn();
    const selection = { regionId: null, activeBytes: [], hoverByte: null };
    const props = { bytes, parsed, onSelect, selection };
    const lens = render(createElement(format.Lens, props));
    fireEvent.click(lens.getByRole('button', { name: /Page 3, stream/ }));
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({
      regionId: 'ogg-page-2-header', activeBytes: [100],
    }));

    lens.rerender(createElement(format.Lens, {
      ...props, selection: { ...selection, activeBytes: [133], regionId: 'ogg-page-2-body' },
    }));
    expect(lens.getByRole('button', { name: /Page 3, stream/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lens.getByRole('button', { name: 'Granule position 1920' }));
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({
      regionId: 'ogg-page-2-header', activeBytes: [106, 107, 108, 109, 110, 111, 112, 113],
    }));
    fireEvent.click(lens.getByRole('button', { name: /Lacing entry 2/ }));
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({
      regionId: 'ogg-page-2-table', activeBytes: [128],
    }));
    fireEvent.click(lens.getByRole('button', { name: '0x0084–0x0086' }));
    expect(onSelect).toHaveBeenLastCalledWith(expect.objectContaining({
      regionId: 'ogg-page-2-body', activeBytes: [132, 133, 134],
    }));
  });
});
