import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { constants, crc32, gunzipSync, gzipSync } from 'node:zlib';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detect, parse } from '../parser';
import { samples } from '../sample';

const clean = samples[0].build;
const recovered = samples[1].build;
const join = (...parts: Uint8Array[]) => Buffer.concat(parts);
const codes = (bytes: Uint8Array) => parse(bytes).diagnostics.map(d => d.code);

describe('GZIP member framing', () => {
  it('requires both magic bytes regardless of extension', () => {
    expect(format.extensions).toEqual(['gz', 'tgz']);
    expect(format.detect(clean(), 'unlabelled.bin')).toBe(true);
    expect(detect(Uint8Array.of(31, 139))).toBe(true);
    for (const prefix of [[], [31], [31, 138], [0x50, 0x4b], [0x89, 0x50]]) {
      expect(detect(Uint8Array.from(prefix), 'archive.tgz')).toBe(false);
    }
  });

  it('decodes exact fixed header, name, block and trailer spans in a nonzero-offset view', () => {
    const bytes = join(Uint8Array.of(0xff), clean(), Uint8Array.of(0xff)).subarray(1, -1);
    expect(gunzipSync(bytes).toString()).toBe('ByteScope observation log\n');
    const { regions, diagnostics } = format.parse(bytes);
    expect(diagnostics).toEqual([]);
    expect(regions.map(r => [r.name, r.start, r.end, r.summary])).toEqual([
      ['Signature', 0, 1, '1F 8B'], ['Method', 2, 2, 'DEFLATE'], ['Flags', 3, 3, 'FNAME'],
      ['Modified', 4, 7, '2024-01-01T00:00:00.000Z'], ['Extra flags', 8, 8, 'Maximum compression'],
      ['OS', 9, 9, 'Unix'], ['Original name', 10, 17, 'log.txt'],
      ['DEFLATE payload', 18, 45, 'Fixed Huffman first block'],
      ['CRC32', 46, 49, '0x9E84C1BF'], ['ISIZE', 50, 53, '26 bytes (mod 2³²)'],
    ]);
    expect(regions[7].fields).toContainEqual({ key: 'BFINAL', value: '1', offset: 18, length: 1 });
  });

  it('locates both damaged checksums and carves the trailing bytes independently', () => {
    const { regions, diagnostics } = parse(recovered());
    expect(diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['header-crc', 40, 41], ['data-crc', 70, 73], ['trailing-data', 78, 79],
    ]);
    expect(regions.find(r => r.name === 'Extra data')?.fields).toContainEqual({
      key: 'BS', value: '2 data bytes', offset: 12, length: 6,
    });
    expect(regions.find(r => r.name === 'Comment')?.summary).toBe('Recovered log');
  });

  it('starts FHCRC and history at each member and gives every region a unique ID', () => {
    const second = recovered().subarray(0, -2);
    second[70] ^= 1;
    new DataView(second.buffer).setUint16(40, crc32(second.subarray(0, 40)) & 0xffff, true);
    const chain = join(clean(), second, gzipSync(''));
    expect(gunzipSync(chain).length).toBe(52);
    const result = parse(chain);
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.filter(r => r.name === 'Signature').map(r => r.start)).toEqual([0, 54, 132]);
    expect(new Set(result.regions.map(r => r.id)).size).toBe(result.regions.length);
    expect(result.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(chain.length);
  });

  it.each([
    ['Stored', { level: 0 }], ['Fixed Huffman', { strategy: constants.Z_FIXED }], ['Dynamic Huffman', { level: 9 }],
  ] as const)('validates %s blocks, including output larger than the history window', (kind, options) => {
    const bytes = gzipSync('the quick brown fox jumps over the lazy dog\n'.repeat(4000), options);
    const result = parse(bytes);
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.find(r => r.category === 'payload')?.summary).toBe(kind + ' first block');
    expect(result.regions.at(-1)?.start).toBe(bytes.length - 4);
    bytes[bytes.length - 4] ^= 1;
    expect(codes(bytes)).toEqual(['isize']);
  });

  it('continues size and boundary checks after reaching the CRC output budget', () => {
    const large = gzipSync(Buffer.alloc(8 * 1024 * 1024 + 1, 0x20));
    const result = parse(join(large, gzipSync('')));
    expect(result.diagnostics).toMatchObject([{ code: 'crc-limit', severity: 'info', start: large.length - 8 }]);
    expect(result.summary).toContain('2 complete GZIP members');
  });
});

describe('forensic diagnostics', () => {
  it.each([
    [2, 9, 'method'], [3, 0xe8, 'reserved-flags'], [18, 7, 'block-type'],
  ] as const)('pins malformed byte %i to its source field', (offset, value, code) => {
    const bytes = clean();
    bytes[offset] = value;
    expect(parse(bytes).diagnostics).toContainEqual(expect.objectContaining({ code, start: offset }));
  });

  it('honors XLEN when a subfield overruns its container and resumes at FNAME', () => {
    const bytes = recovered();
    bytes[14] = 99;
    const result = parse(bytes);
    expect(result.diagnostics[0]).toMatchObject({ code: 'extra-length', start: 14, end: 15 });
    expect(result.regions.find(r => r.name === 'Original name')).toMatchObject({ start: 18, summary: 'log.txt' });
  });

  it('reports damaged stored lengths without inventing a trailer', () => {
    const bytes = gzipSync('sample', { level: 0 });
    bytes[13] ^= 1;
    const result = parse(bytes);
    expect(result.diagnostics[0].code).toBe('stored-length');
    expect(result.regions.some(r => r.category === 'trailer')).toBe(false);
  });

  it('bounds every region, field and diagnostic for every fixture prefix', () => {
    for (const sample of samples) {
      const bytes = sample.build();
      for (let n = 0; n <= bytes.length; n++) {
        const result = parse(bytes.subarray(0, n));
        for (const r of result.regions) {
          expect(r.start >= 0 && r.start <= r.end && r.end < n).toBe(true);
          for (const f of r.fields ?? []) {
            if (f.offset !== undefined) expect(f.offset >= r.start && f.offset + (f.length ?? 1) <= r.end + 1).toBe(true);
          }
        }
        for (const d of result.diagnostics) {
          if (!n) expect(d.start).toBeUndefined();
          else expect(d.start! >= 0 && d.start! <= d.end! && d.end! < n).toBe(true);
        }
        expect(result.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(n);
        if (sample === samples[0] && n < bytes.length) expect(result.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });
});

it('links flag bits to optional bytes and follows hex selections across members', () => {
  const bytes = join(clean(), recovered());
  const parsed = parse(bytes);
  const onSelect = vi.fn();
  const props = { bytes, parsed, onSelect, selection: { regionId: null, activeBytes: [54 + 40], hoverByte: null } };
  const lens = render(createElement(format.Lens, props));
  expect(lens.getByRole('combobox').getAttribute('aria-label')).toBe('Inspect member');
  expect(lens.getByRole('button', { name: 'FHCRC · set' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.keyDown(lens.getByRole('button', { name: 'FNAME · set' }), { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: '2/Original name', activeBytes: [72] });
  fireEvent.click(lens.getByRole('button', { name: 'CRC32' }));
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: '2/CRC32', activeBytes: [124] });
});

it('tracks two fixed blocks sharing a byte and selects the second block header', () => {
  const header = clean().slice(0, 10);
  header[3] = 0;
  const bytes = join(header, Uint8Array.of(0x02, 0x0c, 0), new Uint8Array(8));
  expect(gunzipSync(bytes).length).toBe(0);
  const parsed = parse(bytes);
  expect(parsed.diagnostics).toEqual([]);
  const onSelect = vi.fn();
  const selection = { regionId: 'DEFLATE payload', activeBytes: [11], hoverByte: null };
  const lens = render(createElement(format.Lens, { bytes, parsed, selection, onSelect }));
  const second = lens.getByRole('button', { name: 'Block 2 · Fixed Huffman · bits 90–99' });
  expect(second.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(second);
  expect(onSelect).toHaveBeenCalledWith({ regionId: 'DEFLATE payload', activeBytes: [11] });
});

it('retains a verified CRC32 when ISIZE is missing', () => {
  const bytes = clean().subarray(0, -4);
  const parsed = parse(bytes);
  const selection = { regionId: 'CRC32', activeBytes: [46], hoverByte: null };
  const lens = render(createElement(format.Lens, { bytes, parsed, selection, onSelect: vi.fn() }));
  expect(lens.getByRole('button', { name: 'CRC32' }).textContent).toContain('verified');
  expect(lens.getByText('ISIZE incomplete')).toBeTruthy();
});
