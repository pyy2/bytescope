import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import type { WalData } from '../parser';

const [ledger, damaged] = format.samples;
const frameSize = 24 + 512;
const frameStart = (index: number) => 32 + (index - 1) * frameSize;

function inspect(bytes: Uint8Array) {
  const parsed = format.parse(bytes);
  return { parsed, data: parsed.data as WalData };
}

describe('SQLite WAL detection', () => {
  it('recognizes both exact signatures with any file name', () => {
    for (const sample of [ledger, damaged]) {
      expect(format.detect(sample.build(), 'no-extension')).toBe(true);
      expect(format.detect(sample.build().subarray(0, 4))).toBe(true);
    }
    expect(format.extensions).toEqual(['wal', 'sqlite-wal']);
  });

  it('rejects near misses, short signatures and unrelated files with a WAL extension', () => {
    for (const bytes of [
      [], [0x37], [0x37, 0x7f, 6], [0x37, 0x7f, 6, 0x84], [0x82, 6, 0x7f, 0x37],
      [0x89, 0x50, 0x4e, 0x47], [0x53, 0x51, 0x4c, 0x69], [0x7f, 0x45, 0x4c, 0x46],
    ]) {
      expect(format.detect(Uint8Array.from(bytes), 'data.wal')).toBe(false);
    }
  });
});

describe('WAL layouts and transactions', () => {
  it('decodes all header words and inclusive frame boundaries on a nonzero-offset view', () => {
    const bytes = ledger.build();
    const wrapped = new Uint8Array(bytes.length + 10).fill(0xff);
    wrapped.set(bytes, 5);
    const { parsed, data } = inspect(wrapped.subarray(5, 5 + bytes.length));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.start, r.end])).toEqual([
      [0, 31], [32, 55], [56, 567], [568, 591], [592, 1103], [1104, 1127], [1128, 1639],
    ]);
    expect(data.header?.fields?.map(f => [f.key, f.value, f.offset, f.length])).toEqual([
      ['Magic', '0x377F0682', 0, 4], ['Format version', '3007000', 4, 4],
      ['Page size', '512', 8, 4], ['Checkpoint sequence', '7', 12, 4],
      ['Salt 1', '0x10203040', 16, 4], ['Salt 2', '0xA1B2C3D4', 20, 4],
      ['Checksum 1', '0x1BFB2323', 24, 4], ['Checksum 2', '0xAF98AD69', 28, 4],
    ]);
    expect(data.frames[1].header.fields?.map(f => [f.value, f.offset])).toEqual([
      ['3', 568], ['3', 572], ['0x10203040', 576], ['0xA1B2C3D4', 580],
      ['0xD1904629', 584], ['0x5AC7304A', 588],
    ]);
    expect(data.frames.map(f => [f.pageNumber, f.commitSize])).toEqual([[2, 0], [3, 3], [2, 3]]);
    expect(data.frames.map(f => f.checksum?.computed)).toEqual([
      [0xd3968dfc, 0x7950e73f], [0xd1904629, 0x5ac7304a], [0xe1c6eb0f, 0xf5dc4885],
    ]);
    expect(data).toMatchObject({ order: 'little', commits: 2, lastCommit: 3 });
    expect(parsed.bloat.reduce((sum, s) => sum + s.bytes, 0)).toBe(bytes.length);
  });

  it('finds the damaged big-endian commit and verifies it after restoring the page byte', () => {
    const bytes = damaged.build();
    const { parsed, data } = inspect(bytes);
    expect(parsed.diagnostics).toMatchObject([{ code: 'FRAME_CHECKSUM', start: 1120, end: 1127 }]);
    expect(data).toMatchObject({ order: 'big', commits: 1, lastCommit: 2 });
    expect(data.frames.map(f => f.validPrefix)).toEqual([true, true, false]);
    bytes[bytes.length - 1] ^= 1;
    const repaired = inspect(bytes);
    expect(repaired.parsed.diagnostics).toEqual([]);
    expect(repaired.data.frames[2].checksum?.computed).toEqual([0x15bc540b, 0x7a2188c5]);
  });

  it('propagates a changed page through every following checksum', () => {
    const bytes = ledger.build();
    bytes[56] ^= 0x08;
    const { data, parsed } = inspect(bytes);
    expect(parsed.diagnostics.map(d => d.start)).toEqual([48, 584, 1120]);
    expect(data.lastCommit).toBe(0);
  });

  it.each([
    [24, 'HEADER_CHECKSUM', 24, 31],
    [frameStart(1) + 12, 'SALT_MISMATCH', 40, 47],
    [frameStart(1) + 16, 'FRAME_CHECKSUM', 48, 55],
  ] as const)('keeps subsequent computed sums independent of stored checksums and salts at %i',
    (offset, code, start, end) => {
      const bytes = ledger.build();
      bytes[offset] ^= 1;
      const { parsed, data } = inspect(bytes);
      expect(parsed.diagnostics).toMatchObject([{ code, start, end }]);
      expect(data.frames[2].checksum?.matches).toBe(true);
      expect(data.frames[2].validPrefix).toBe(false);
      expect(data.commits).toBe(0);
    });

  it('keeps a verified frame without a commit outside the committed snapshot', () => {
    const { data, parsed } = inspect(ledger.build().subarray(0, frameStart(2)));
    expect(parsed.diagnostics).toEqual([]);
    expect(data.frames[0].validPrefix).toBe(true);
    expect(data.lastCommit).toBe(0);
  });

  it('accepts a header without frames and both legal page-size extremes', () => {
    const bytes = ledger.build().subarray(0, 32);
    expect(inspect(bytes).parsed.diagnostics).toEqual([]);
    new DataView(bytes.buffer).setUint32(8, 65536);
    expect(inspect(bytes).parsed.diagnostics.map(d => d.code)).toEqual(['HEADER_CHECKSUM']);
  });

  it.each([
    [0, 0, 'INVALID_MAGIC'], [4, 3007001, 'UNSUPPORTED_VERSION'],
    [8, 0, 'INVALID_PAGE_SIZE'], [8, 1, 'INVALID_PAGE_SIZE'],
    [8, 700, 'INVALID_PAGE_SIZE'], [8, 0xffffffff, 'INVALID_PAGE_SIZE'],
  ] as const)('locates unusable header word at %i with value %i', (offset, value, code) => {
    const bytes = ledger.build();
    new DataView(bytes.buffer).setUint32(offset, value);
    const { parsed, data } = inspect(bytes);
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code, start: offset, end: offset + 3 }));
    expect(data.frames).toHaveLength(0);
    expect(data.remainder).toMatchObject({ start: 32, end: bytes.length - 1 });
  });

  it('locates an illegal page number even when the frame is complete', () => {
    const bytes = ledger.build();
    new DataView(bytes.buffer).setUint32(32, 0);
    expect(inspect(bytes).parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'INVALID_PAGE_NUMBER', start: 32, end: 35,
    }));
  });

  it('parses every prefix, accounts for every available byte, and bounds every field and diagnostic', () => {
    const bytes = ledger.build();
    for (let size = 0; size <= bytes.length; size++) {
      const { parsed } = inspect(bytes.subarray(0, size));
      let next = 0;
      for (const r of parsed.regions) {
        if (r.start !== next || r.end < r.start || r.end >= size) throw Error(`Invalid region at size ${size}`);
        for (const f of r.fields ?? []) {
          if (f.offset! < r.start || f.offset! + f.length! - 1 > r.end) throw Error(`Invalid field at size ${size}`);
        }
        next = r.end + 1;
      }
      expect(next).toBe(size);
      const remainder = (size - 32) % frameSize;
      const expectedCode = size < 32 ? 'TRUNCATED_HEADER'
        : remainder === 0 ? undefined
        : remainder < 24 ? 'TRUNCATED_FRAME_HEADER' : 'TRUNCATED_PAGE';
      expect(parsed.diagnostics.map(d => d.code)).toEqual(expectedCode ? [expectedCode] : []);
      for (const d of parsed.diagnostics) {
        if (size === 0) {
          expect(d.start).toBeUndefined();
        } else {
          expect(d.start).toBeGreaterThanOrEqual(0);
          expect(d.end).toBeGreaterThanOrEqual(d.start!);
          expect(d.end).toBeLessThan(size);
        }
      }
    }
  });
});

describe('WAL lens selection', () => {
  afterEach(cleanup);

  it('follows an interior hex selection and sends exact word and page offsets back', () => {
    const bytes = damaged.build();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const props = { parsed, bytes, onSelect, selection: { regionId: null, activeBytes: [1639], hoverByte: null } };
    const ui = render(createElement(format.Lens, props));
    expect(screen.getByText('Mismatch')).toBeTruthy();
    const page = screen.getByRole('button', { name: /Page 2 image/ });
    expect(page.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(page);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'frame-3-page', activeBytes: [1128] });
    fireEvent.click(screen.getByRole('button', { name: /Commit size/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'frame-3-header', activeBytes: [1108, 1109, 1110, 1111] });
    ui.rerender(createElement(format.Lens, {
      ...props, selection: { regionId: 'wal-header', activeBytes: [], hoverByte: null },
    }));
    expect(screen.getByRole('heading', { name: 'WAL header' })).toBeTruthy();
  });
});
