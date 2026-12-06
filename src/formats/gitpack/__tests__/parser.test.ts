import { createHash } from 'node:crypto';
import { deflateSync } from 'node:zlib';
import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';

const healthy = format.samples[0].build();

describe('Git Packfile', () => {
  it('requires the exact PACK signature regardless of extension', () => {
    expect(format.detect(healthy, 'unknown.bin')).toBe(true);
    expect(format.detect(healthy.subarray(0, 4))).toBe(true);
    expect(format.detect(healthy.subarray(0, 3), 'broken.pack')).toBe(false);
    expect(format.detect(Uint8Array.of(0x89, 0x50, 0x4e, 0x47), 'image.pack')).toBe(false);
  });

  it('maps each object and its stream through the final SHA-1', () => {
    const padded = new Uint8Array(healthy.length + 5);
    padded.set(healthy, 5);
    const { regions, diagnostics } = format.parse(padded.subarray(5));
    expect(diagnostics).toEqual([]);
    expect(regions.map(r => [r.start, r.end])).toEqual([
      [0, 11], [12, 13], [14, 124], [125, 126], [127, 171], [172, 173],
      [174, 203], [204, 204], [205, 205], [206, 219], [220, 239],
    ]);
    expect(regions[0].fields?.map(f => f.value)).toEqual(['PACK', '2', '4']);
    expect(regions.filter(r => r.category === 'metadata').map(r => r.fields?.map(f => f.value))).toEqual([
      ['commit', '143'], ['tree', '36'], ['blob', '22'], ['OFS_DELTA', '6'],
    ]);
    expect(regions[8].fields?.[0].value).toBe('172');
    expect(regions[10].summary).toBe('a325c9c96c3d901f81764053fc6f759d676b9260');
  });

  it('locates a misdirected delta and stale pack checksum', () => {
    const { diagnostics } = format.parse(format.samples[1].build());
    expect(diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['BAD_BASE', 205, 205], ['BAD_SHA1', 220, 239],
    ]);
  });

  it('diagnoses every truncated prefix with bounded byte ranges', () => {
    for (let n = 0; n < healthy.length; n++) {
      const { regions, diagnostics } = format.parse(healthy.subarray(0, n));
      expect(diagnostics.length).toBeGreaterThan(0);
      for (const r of [...regions, ...diagnostics]) {
        if (n === 0) expect(r.start).toBeUndefined();
        else expect(r.start! >= 0 && r.start! <= r.end! && r.end! < n).toBe(true);
      }
    }
  });

  it('resolves a multi-byte relative base from the start of the delta header', () => {
    const header = Buffer.from('5041434b0000000200000002', 'hex');
    const blob = Buffer.alloc(200, 65);
    const base = Buffer.concat([Buffer.from([0xb8, 0x0c]), deflateSync(blob, { level: 0 })]);
    expect(base.length).toBe(213);
    // 213 = (0 + 1) * 128 + 85 in Git's biased offset encoding.
    const delta = Buffer.from([0xc8, 1, 1, 1, 65]);
    const body = Buffer.concat([header, base, Buffer.from([0x65, 0x80, 85]), deflateSync(delta)]);
    const pack = Buffer.concat([body, createHash('sha1').update(body).digest()]);
    const { diagnostics, regions } = format.parse(pack);
    expect(diagnostics).toEqual([]);
    expect(regions.find(r => r.id === 'object-2-base')).toMatchObject({
      start: 226, end: 227, fields: [{ key: 'Base position', value: '12', offset: 226, length: 2 }],
    });
  });

  it('follows an incoming byte selection and selects the base object on click', () => {
    const onSelect = vi.fn();
    const lens = render(createElement(format.Lens, {
      bytes: healthy, parsed: format.parse(healthy), onSelect,
      selection: { activeBytes: [205], regionId: null, hoverByte: null },
    }));
    expect(lens.getByRole('button', { name: /Base offset/ }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lens.getByRole('button', { name: /Inspect base #3 blob/ }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'object-3', activeBytes: [172] });
    lens.unmount();
  });

  it.each([0, 1, 9])('tracks block boundaries at zlib level %i', level => {
    const content = Buffer.from('a line of input\n'.repeat(4096));
    const header = Buffer.from('5041434b0000000200000001b08020', 'hex');
    const body = Buffer.concat([header, deflateSync(content, { level })]);
    const pack = Buffer.concat([body, createHash('sha1').update(body).digest()]);
    expect(format.parse(pack).diagnostics).toEqual([]);
  });
});
