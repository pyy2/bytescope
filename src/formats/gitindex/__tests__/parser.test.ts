import { createHash } from 'node:crypto';
import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import type { GitIndexData } from '../parser';

const clean = format.samples[0].build();
const conflict = format.samples[1].build();

function signedIndex(version: number, entries: Uint8Array[], extension = Buffer.alloc(0)) {
  const header = Buffer.from(clean.subarray(0, 12));
  header.writeUInt32BE(version, 4);
  header.writeUInt32BE(entries.length, 8);
  const body = Buffer.concat([header, ...entries, extension]);
  return Buffer.concat([body, createHash('sha1').update(body).digest()]);
}

function ext(name: string, payload: Uint8Array) {
  const header = Buffer.alloc(8);
  header.write(name);
  header.writeUInt32BE(payload.length, 4);
  return Buffer.concat([header, payload]);
}

describe('Git Staging Index', () => {
  it('detects the four signature bytes independently of the file name', () => {
    expect(format.extensions).toEqual(['index', 'gitindex']);
    expect(format.detect(clean, 'index')).toBe(true);
    expect(format.detect(conflict.subarray(0, 4), 'other.bin')).toBe(true);
    expect(format.detect(clean.subarray(0, 3), 'cache.gitindex')).toBe(false);
    expect(format.detect(Buffer.from('DIRX'), 'index')).toBe(false);
    expect(format.detect(Buffer.from('89504e470d0a1a0a', 'hex'), 'image.index')).toBe(false);
  });

  it('decodes the canonical cache, directory records and digest at exact offsets in a subview', () => {
    const buffer = Buffer.concat([Buffer.alloc(13), clean, Buffer.alloc(7)]);
    const parsed = format.parse(buffer.subarray(13, 13 + clean.length));
    const data = parsed.data as GitIndexData;
    expect(parsed.diagnostics).toEqual([]);
    expect(data).toMatchObject({ version: 2, declaredCount: 3, checksum: 'Verified' });
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['DIRC header', 0, 11], ['README.md', 12, 83], ['src/main.ts', 84, 163],
      ['src/util.ts', 164, 243], ['TREE', 244, 304], ['SHA-1 trailer', 305, 324],
    ]);
    expect(parsed.regions[0].fields?.map(f => [f.value, f.offset])).toEqual([['DIRC', 0], ['2', 4], ['3', 8]]);
    expect(data.entries[0].region.fields).toEqual(expect.arrayContaining([
      { key: 'ctime seconds', value: '1700000000', offset: 12, length: 4 },
      { key: 'ctime nanoseconds', value: '125000000', offset: 16, length: 4 },
      { key: 'mtime seconds', value: '1700000000', offset: 20, length: 4 },
      { key: 'mtime nanoseconds', value: '625000000', offset: 24, length: 4 },
      { key: 'Mode', value: '100644', offset: 36, length: 4 },
      { key: 'File size', value: '12', offset: 48, length: 4 },
      { key: 'Object SHA-1', value: '4f7d4ac3295efeb6b8b1f476db48306c0ac37ddc', offset: 52, length: 20 },
      { key: 'Stage', value: '0 · Staged', offset: 72, length: 2 },
      { key: 'Pathname', value: 'README.md', offset: 74, length: 10 },
    ]));
    const nodes = data.extensions[0].nodes;
    expect(nodes.map(n => [n.depth, n.region.name, n.entries, n.region.start, n.region.end])).toEqual([
      [0, '/', 3, 252, 276], [1, 'src/', 2, 277, 304],
    ]);
    expect(nodes[1].region.fields?.at(-1)).toEqual({
      key: 'Tree SHA-1', value: '72c83725a60eb499353a3ea78465d118c8ec0aa0', offset: 285, length: 20,
    });
    expect(parsed.regions.at(-1)?.fields?.[0].value).toBe('62e8b2a87b21b721bd414442c4c6a20680308431');
    expect(parsed.bloat.reduce((total, slice) => total + slice.bytes, 0)).toBe(clean.length);
  });

  it('recovers v4 merge stages and invalidated tree records despite a damaged checksum', () => {
    const parsed = format.parse(conflict);
    const data = parsed.data as GitIndexData;
    expect(data.entries.map(e => [e.path, e.stage, e.region.start, e.region.end])).toEqual([
      ['src/main.ts', 1, 12, 86], ['src/main.ts', 2, 87, 150], ['src/main.ts', 3, 151, 214],
    ]);
    expect(data.extensions[0].nodes.map(n => [n.entries, n.region.start, n.region.end])).toEqual([
      [-1, 223, 228], [-1, 229, 237],
    ]);
    expect(data.checksum).toBe('Mismatch');
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([['CHECKSUM_MISMATCH', 238, 257]]);
  });

  it('reads v3 extended flags and aligns from the entry start', () => {
    const prefix = Buffer.from(clean.subarray(12, 74));
    prefix.writeUInt16BE(0xc003, 60);
    const entry = Buffer.concat([prefix, Buffer.from([0x60, 0]), Buffer.from('run'), Buffer.alloc(5)]);
    const parsed = format.parse(signedIndex(3, [entry]));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[1]).toMatchObject({ name: 'run', start: 12, end: 83 });
    expect(parsed.regions[1].fields).toEqual(expect.arrayContaining([
      { key: 'Assume valid', value: 'Yes', offset: 72, length: 2 },
      { key: 'Skip worktree', value: 'Yes', offset: 74, length: 2 },
      { key: 'Intent to add', value: 'Yes', offset: 74, length: 2 },
      { key: 'Padding', value: '4 bytes', offset: 80, length: 4 },
    ]));
  });

  it('uses biased multi-byte strip counts and unsigned pathname bytes for v4 ordering', () => {
    function entry(length: number, strip: number[], suffix: Buffer) {
      const prefix = Buffer.from(clean.subarray(12, 74));
      prefix.writeUInt16BE(length, 60);
      return Buffer.concat([prefix, Buffer.from(strip), suffix, Buffer.alloc(1)]);
    }
    // Retain "x", strip 130 bytes (80 02), and append a non-UTF-8 byte.
    const first = entry(131, [0], Buffer.from('x' + 'a'.repeat(130)));
    const second = entry(2, [0x80, 2], Buffer.from([0xfe]));
    const third = entry(2, [1], Buffer.from([0xff]));
    const parsed = format.parse(signedIndex(4, [first, second, third]));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[2].fields).toContainEqual({ key: 'Strip from previous', value: '130', offset: 269, length: 2 });
    expect(format.parse(signedIndex(4, [first, second, second])).diagnostics.map(d => d.code)).toContain('BAD_STRIP');
    third[63] = 97;
    expect(format.parse(signedIndex(4, [first, second, third])).diagnostics.map(d => d.code)).toEqual(['ENTRY_ORDER']);
  });

  it('pinpoints damaged lengths, padding, ordering and cache-tree framing', () => {
    const reg = Buffer.from(clean.subarray(84, 164));
    reg.writeUInt16BE(9, 60);
    reg[reg.length - 1] = 0x42;
    const parsed = format.parse(signedIndex(2, [reg, clean.subarray(12, 84)]));
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['NAME_LENGTH', 72, 73], ['BAD_PADDING', 91, 91], ['ENTRY_ORDER', 154, 163],
    ]);
    const extensions = Buffer.concat([
      ext('TEST', Buffer.from('opaque')),
      ext('TREE', Buffer.from([0, 49, 32, 48, 10])),
      ext('NEXT', Buffer.alloc(0)),
    ]);
    const malformed = format.parse(signedIndex(2, [], extensions));
    expect(malformed.diagnostics.map(d => d.code)).toEqual(['TREE_OID']);
    expect(malformed.regions.at(-2)?.name).toBe('NEXT');
    expect(format.parse(signedIndex(2, [], ext('TREE', Buffer.from('\u0000-1 1\n')))).diagnostics[0].code).toBe('TREE_CHILDREN');
    expect(format.parse(signedIndex(2, [], ext('TREE', Buffer.from('bad')))).diagnostics[0].code).toBe('TREE_RECORD');
  });

  it('accepts empty indexes and recognizes skipped hashes', () => {
    const empty = signedIndex(2, []);
    expect(format.parse(empty).diagnostics).toEqual([]);
    empty.fill(0, 12);
    expect(format.parse(empty).diagnostics.map(d => d.code)).toEqual(['CHECKSUM_SKIPPED']);
  });

  it('preserves the last complete record when only part of the SHA-1 trailer survives', () => {
    const withTree = clean.subarray(0, clean.length - 7);
    const withoutTree = signedIndex(2, [clean.subarray(12, 84)]).subarray(0, 87);
    for (const [bytes, start] of [[withTree, 305], [withoutTree, 84]] as const) {
      const parsed = format.parse(bytes);
      expect(parsed.diagnostics.map(d => d.code)).toEqual(['SHORT_CHECKSUM']);
      expect(parsed.regions.at(-1)).toMatchObject({ id: 'checksum', start, end: bytes.length - 1 });
      expect(parsed.regions.at(-2)?.end).toBe(start - 1);
    }
  });

  it.each([clean, conflict])('bounds all regions, fields and diagnostics on every prefix', bytes => {
    for (let n = 0; n <= bytes.length; n++) {
      const { regions, diagnostics } = format.parse(bytes.subarray(0, n));
      if (n < bytes.length) expect(diagnostics.length).toBeGreaterThan(0);
      for (const r of flattenRegions(regions)) {
        expect(r.start >= 0 && r.end >= r.start && r.end < n).toBe(true);
        for (const f of r.fields ?? []) {
          if (f.offset !== undefined) expect(f.offset >= r.start && f.offset + (f.length ?? 1) <= r.end + 1).toBe(true);
        }
      }
      for (const d of diagnostics) {
        if (!n) expect(d.start).toBeUndefined();
        else expect(d.start! >= 0 && d.start! <= d.end! && d.end! < n).toBe(true);
      }
    }
  });

  it('follows incoming byte selections and sends field and directory selections to the hex view', () => {
    const onSelect = vi.fn();
    const props = { bytes: clean, parsed: format.parse(clean), onSelect };
    const lens = render(createElement(format.Lens, {
      ...props, selection: { activeBytes: [37], regionId: null, hoverByte: null },
    }));
    const modeButton = lens.getByRole('button', { name: 'Mode 100644' });
    expect(modeButton.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(modeButton);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'entry-0', activeBytes: [36, 37, 38, 39] });
    fireEvent.click(lens.getByRole('button', { name: /src\/ 2 entries/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'ext-0-node-1', activeBytes: [277] });
    lens.rerender(createElement(format.Lens, {
      ...props, selection: { activeBytes: [], regionId: 'ext-0-node-1', hoverByte: null },
    }));
    expect(lens.getByRole('button', { name: /Tree SHA-1/ })).toBeTruthy();
    lens.unmount();
  });
});
