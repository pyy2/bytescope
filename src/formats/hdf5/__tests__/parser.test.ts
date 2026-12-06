import { createElement } from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detectHdf5, HDF5_SIGNATURE, metadataChecksum, parseHdf5 } from '../parser';
import type { Hdf5Data } from '../parser';
import { hdf5Samples } from '../sample';

const [thermistor, capture] = hdf5Samples;
afterEach(cleanup);

function seal(bytes: Uint8Array, start: number, end: number) {
  new DataView(bytes.buffer, bytes.byteOffset).setUint32(end, metadataChecksum(bytes, start, end), true);
}

// Four-byte addresses and two-byte lengths deliberately put the old root
// symbol entry's address somewhere other than the common 64-bit layout.
function legacy(version: number): Uint8Array {
  const bytes = new Uint8Array(512);
  const dv = new DataView(bytes.buffer);
  bytes.set(HDF5_SIGNATURE);
  bytes.set([version, 0, 0, 0, 0, 4, 2, 0, 4, 0, 16, 0], 8);
  const addr = version === 0 ? 24 : 28;
  if (version === 1) dv.setUint16(24, 32, true);
  dv.setUint32(addr + 4, 0xffffffff, true);
  dv.setUint32(addr + 8, bytes.length, true);
  dv.setUint32(addr + 12, 0xffffffff, true);
  const rootField = addr + 18;
  dv.setUint32(rootField, 128, true);
  dv.setUint32(rootField + 4, 1, true);
  dv.setUint32(rootField + 12, 256, true);
  dv.setUint32(rootField + 16, 320, true);

  bytes.set([1, 0, 1, 0, 1, 0, 0, 0, 16, 0, 0, 0], 128);
  bytes.set([17, 0, 8, 0, 0, 0, 0, 0], 144);
  dv.setUint32(152, 256, true);
  dv.setUint32(156, 320, true);
  bytes.set([0x54, 0x52, 0x45, 0x45], 256);
  bytes.fill(255, 264, 272);
  bytes.set([0x48, 0x45, 0x41, 0x50], 320);
  dv.setUint16(328, 16, true);
  dv.setUint16(330, 1, true);
  dv.setUint32(332, 336, true);
  return bytes;
}

describe('HDF5 identification', () => {
  it('requires all eight magic bytes independent of the suffix', () => {
    const bytes = thermistor.build();
    expect(format.extensions).toEqual(['h5', 'hdf5']);
    expect(detectHdf5(bytes, 'instrument.bin')).toBe(true);
    for (let i = 0; i < 8; i++) {
      const bad = bytes.slice();
      bad[i] ^= 1;
      expect(detectHdf5(bad, 'instrument.h5')).toBe(false);
      expect(detectHdf5(bytes.subarray(0, i), 'instrument.hdf5')).toBe(false);
    }
    expect(detectHdf5(Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10))).toBe(false);
  });

  it.each([256, 512, 768, 1024, 2048])('checks legal user block boundary %i', offset => {
    const bytes = new Uint8Array(offset + 8);
    bytes.set(HDF5_SIGNATURE, offset);
    expect(detectHdf5(bytes)).toBe([512, 1024, 2048].includes(offset));
  });
});

describe('superblocks and object headers', () => {
  it('decodes the thermistor group, link, and dataset at their encoded offsets', () => {
    const bytes = thermistor.build();
    const parsed = parseHdf5(bytes);
    expect(bytes.length).toBe(203);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['HDF5 signature', 0, 7], ['Superblock', 8, 47], ['Root group', 48, 115], ['/temperature_mK', 128, 202],
    ]);
    expect(parsed.regions[1].fields).toEqual(expect.arrayContaining([
      { key: 'Superblock version', value: '3', offset: 8, length: 1 },
      { key: 'Offset width', value: '8', offset: 9, length: 1 },
      { key: 'Length width', value: '8', offset: 10, length: 1 },
      { key: 'End of file address', value: '203', offset: 28, length: 8 },
      { key: 'Root group object header', value: '0x30', offset: 36, length: 8 },
    ]));
    expect(parsed.regions[2].fields).toContainEqual({ key: 'Link name', value: 'temperature_mK', offset: 90, length: 14 });
    const data = parsed.data as Hdf5Data;
    expect(data.pointers.map(p => [p.label, p.offset, p.target])).toEqual([
      ['Superblock extension', 20, null], ['Root group object header', 36, 48],
      ['Fractal heap', 61, null], ['Name index B-tree', 69, null], ['/temperature_mK', 104, 128],
    ]);
    expect(data.checks.map(c => [c.offset, c.computed === c.stored])).toEqual([[44, true], [112, true], [199, true]]);
    const dv = new DataView(bytes.buffer);
    expect(Array.from({ length: 6 }, (_, i) => dv.getInt32(175 + 4 * i, true))).toEqual([
      294150, 294186, 294173, 294191, 294208, 294219,
    ]);
  });

  it.each([0, 1])('reads legacy v%i mixed-width symbol entries and cached group indexes', version => {
    const parsed = parseHdf5(legacy(version));
    const data = parsed.data as Hdf5Data;
    const addr = version === 0 ? 24 : 28;
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['HDF5 signature', 0, 7], ['Superblock', 8, addr + 45], ['Root group', 128, 159],
      ['Group B-tree', 256, 271], ['Local name heap', 320, 335],
    ]);
    expect(data.pointers).toContainEqual(expect.objectContaining({ label: 'Root group object header', offset: addr + 18, target: 128 }));
    expect(data.pointers).toContainEqual(expect.objectContaining({ label: 'Group B-tree', offset: 152, target: 256 }));
    expect(data.checks).toEqual([]);
    if (version === 1) {
      expect(parsed.regions[1].fields).toContainEqual({ key: 'Indexed storage internal K', value: '32', offset: 24, length: 2 });
    }
  });

  it.each([0, 512])('resolves v2 relative pointers with a user block and stored base %i', storedBase => {
    const source = thermistor.build();
    source[8] = 2;
    const dv = new DataView(source.buffer);
    dv.setBigUint64(12, BigInt(storedBase), true);
    dv.setBigUint64(28, BigInt(source.length + storedBase), true);
    seal(source, 0, 44);
    const backing = new Uint8Array(source.length + 512 + 9);
    const bytes = backing.subarray(7, backing.length - 2);
    bytes.set(source, 512);
    const parsed = parseHdf5(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[0]).toMatchObject({ id: 'user-block', start: 0, end: 511 });
    expect(parsed.regions.find(r => r.id === 'root')).toMatchObject({ start: 560, end: 627 });
    expect((parsed.data as Hdf5Data).checks[0].offset).toBe(556);
  });

  it('reads flagged v2 headers and follows a continuation with creation-order fields', () => {
    const bytes = new Uint8Array(210);
    bytes.set(thermistor.build().subarray(0, 48));
    const dv = new DataView(bytes.buffer);
    dv.setBigUint64(28, 210n, true);
    seal(bytes, 0, 44);
    bytes.set([0x4f, 0x48, 0x44, 0x52, 2, 0x35], 48); // Times, phase change, creation order, u16 chunk size
    dv.setUint16(74, 22, true);
    bytes.set([16, 16, 0, 0, 0, 0], 76);
    dv.setBigUint64(82, 160n, true);
    dv.setBigUint64(90, 50n, true);
    seal(bytes, 48, 98);
    bytes.set([0x4f, 0x43, 0x48, 0x4b, 2, 34, 0, 0, 0, 0, 0, 3], 160);
    bytes.fill(255, 180, 204);
    seal(bytes, 160, 206); // Two gap bytes at the end of the continuation.
    const parsed = parseHdf5(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect((parsed.data as Hdf5Data).pointers).toContainEqual(expect.objectContaining({
      label: 'Creation order B-tree', offset: 196, target: null,
    }));
    expect(parsed.regions.at(-1)).toMatchObject({ name: 'Header continuation', start: 160, end: 209 });
  });
});

describe('metadata integrity', () => {
  it('matches independent lookup3 reference vectors', () => {
    expect(metadataChecksum(new Uint8Array())).toBe(0xdeadbeef);
    expect(metadataChecksum(new TextEncoder().encode('Four score and seven years ago'))).toBe(0x17770551);
  });

  it('distinguishes missing index blocks from a damaged B-tree header', () => {
    const parsed = parseHdf5(capture.build());
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['INVALID_EOF', 28, 35], ['INVALID_POINTER', 244, 251],
      ['INVALID_POINTER', 288, 295], ['CHECKSUM_MISMATCH', 306, 309],
    ]);
    expect(parsed.regions.slice(-2).map(r => [r.name, r.start, r.end])).toEqual([
      ['Fractal heap', 112, 257], ['B-tree v2 header', 272, 309],
    ]);
    const data = parsed.data as Hdf5Data;
    expect(data.checks.map(c => [c.offset, c.computed === c.stored])).toEqual([
      [44, true], [83, true], [254, true], [306, false],
    ]);
    expect(data.pointers).toContainEqual(expect.objectContaining({ label: 'Fractal heap', offset: 61, target: 112 }));
    expect(data.pointers).toContainEqual(expect.objectContaining({ label: 'Name index B-tree', offset: 69, target: 272 }));
  });

  it('follows the heap and index roots when the target prefixes are available', () => {
    const bytes = new Uint8Array(2048);
    bytes.set(capture.build());
    bytes[288] ^= 0x80;
    bytes.set([0x42, 0x54, 0x4c, 0x46, 0, 5], 512);
    bytes.set([0x46, 0x48, 0x44, 0x42, 0, 112], 1024);
    const parsed = parseHdf5(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.slice(-2).map(r => r.name)).toEqual(['B-tree leaf', 'Direct heap block']);
  });

  it('retains all significant address bits and distinguishes undefined from out of range', () => {
    const bytes = thermistor.build();
    const dv = new DataView(bytes.buffer);
    dv.setBigUint64(36, (1n << 60n) + 1n, true);
    const parsed = parseHdf5(bytes);
    expect(parsed.diagnostics.map(d => [d.code, d.start])).toEqual([['INVALID_POINTER', 36], ['CHECKSUM_MISMATCH', 44]]);
    expect((parsed.data as Hdf5Data).pointers[1].value).toBe('0x1000000000000001');
    bytes.fill(255, 36, 44);
    expect(parseHdf5(bytes).diagnostics[0].code).toBe('MISSING_POINTER');
  });

  it('excludes bytes beyond logical EOF from pointer targets', () => {
    const bytes = new Uint8Array(300);
    bytes.set(thermistor.build());
    new DataView(bytes.buffer).setBigUint64(36, 240n, true);
    seal(bytes, 0, 44);
    const parsed = parseHdf5(bytes);
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['TRAILING_BYTES', 203, 299], ['INVALID_POINTER', 36, 43],
    ]);
  });

  it('detects incompatible index pointers even when both headers have valid checksums', () => {
    const bytes = capture.build();
    new DataView(bytes.buffer).setBigUint64(69, 112n, true);
    seal(bytes, 48, 83);
    const parsed = parseHdf5(bytes);
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'CONFLICTING_TARGET', start: 112, end: 112,
    }));
    expect(parsed.regions.filter(r => r.start === 112)).toHaveLength(1);
  });

  it('bounds an eight-byte chunk length and a message body shorter than its pointer', () => {
    const bytes = thermistor.build();
    bytes[53] = 3;
    bytes.fill(255, 54, 62);
    expect(parseHdf5(bytes).diagnostics).toContainEqual(expect.objectContaining({
      code: 'TRUNCATED_STRUCTURE', start: 62, end: bytes.length - 1,
    }));
    const malformed = thermistor.build();
    malformed[56] = 7;
    seal(malformed, 48, 112);
    expect(parseHdf5(malformed).diagnostics).toContainEqual(expect.objectContaining({
      code: 'TRUNCATED_STRUCTURE', start: 61, end: 65,
    }));
  });

  it('reports unsupported versions, widths and broken target signatures', () => {
    for (const [offset, value, code] of [
      [8, 4, 'UNSUPPORTED_VERSION'], [9, 0, 'INVALID_WIDTH'], [10, 7, 'INVALID_WIDTH'], [48, 0, 'INVALID_TARGET'],
    ] as const) {
      const bytes = thermistor.build();
      bytes[offset] = value;
      expect(parseHdf5(bytes).diagnostics[0]).toMatchObject({ code, start: offset });
    }
  });

  it.each([thermistor.build(), capture.build(), legacy(1)].map(bytes => ({ bytes })))(
    'keeps all ranges in bounds for every truncated prefix', ({ bytes }) => {
      for (let length = 0; length <= bytes.length; length++) {
        const parsed = parseHdf5(bytes.subarray(0, length));
        expect(parsed.formatId).toBe('hdf5');
        const ranges = [
          ...parsed.regions,
          ...parsed.diagnostics.filter(d => d.start !== undefined),
          ...parsed.regions.flatMap(r => (r.fields ?? []).map(f => ({ start: f.offset, end: f.offset! + f.length! - 1 }))),
        ];
        expect(ranges.every(r => r.start! >= 0 && r.end! >= r.start! && r.end! < length)).toBe(true);
        if (length < bytes.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      }
    },
  );
});

describe('address map selection', () => {
  it('selects pointer bytes, navigates to a target, and reflects hex selections', () => {
    const bytes = capture.build();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const lens = (regionId: string, activeBytes: number[]) => createElement(format.Lens, {
      bytes, parsed, onSelect, selection: { regionId, activeBytes, hoverByte: null },
    });
    const { rerender } = render(lens('root', [61]));
    fireEvent.click(screen.getByRole('button', { name: 'Offset width, 8 bytes' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'superblock', activeBytes: [9] });
    fireEvent.click(screen.getByRole('button', { name: /^Fractal heap 8 B/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'root', activeBytes: [61, 62, 63, 64, 65, 66, 67, 68] });
    fireEvent.click(screen.getByRole('button', { name: 'Follow Fractal heap to 0x0070' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'heap-112', activeBytes: [112] });
    rerender(lens('btree-272', [307]));
    expect(screen.getByRole('button', { name: 'Select B-tree v2 header' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: /Lookup3 mismatch/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'btree-272', activeBytes: [306, 307, 308, 309] });
  });
});
