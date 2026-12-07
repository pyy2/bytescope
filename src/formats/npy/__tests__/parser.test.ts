import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ByteRegion, ParsedFile } from '../../../core/types';
import { format } from '../index';
import { detectNpy, parseNpy, tensorValue, type NpyData } from '../parser';

const text = (value: string) => new TextEncoder().encode(value);
const magic = [0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59];
const dictionary = (dtype: string, shape = '(1,)') =>
  `{'shape': ${shape}, "fortran_order": True, 'descr': ${dtype}}`;
const dataOf = (parsed: ParsedFile) => parsed.data as NpyData;

function file(header: string, payload: ArrayLike<number> = [], major = 1) {
  const encoded = text(header);
  const prefix = major === 1 ? 10 : 12;
  const start = Math.ceil((prefix + encoded.length + 1) / 64) * 64;
  const bytes = new Uint8Array(start + payload.length);
  const view = new DataView(bytes.buffer);
  bytes.set([...magic, major, 0]);
  if (major === 1) view.setUint16(8, start - prefix, true);
  else view.setUint32(8, start - prefix, true);
  bytes.fill(32, prefix, start - 1);
  bytes.set(encoded, prefix);
  bytes[start - 1] = 10;
  bytes.set(payload, start);
  return bytes;
}

function ranges(regions: ByteRegion[]) {
  return regions.map(({ id, start, end }) => [id, start, end]);
}

afterEach(cleanup);

describe('NumPy array inspection', () => {
  it('requires all six magic bytes regardless of extension', () => {
    const bytes = format.samples[0].build();
    expect(format.detect(bytes, 'renamed.bin')).toBe(true);
    expect(detectNpy(bytes.subarray(0, 6))).toBe(true);
    for (let i = 0; i < magic.length; i++) {
      expect(detectNpy(bytes.subarray(0, i), 'x.npy')).toBe(false);
      const damaged = bytes.slice();
      damaged[i] ^= 0xff;
      expect(detectNpy(damaged, 'x.npy')).toBe(false);
    }
    expect(format.detect(text('PK\x03\x04'), 'archive.npy')).toBe(false);
  });

  it('decodes the canonical grid, including every header value span and tensor boundary', () => {
    const bytes = format.samples[0].build();
    const parsed = format.parse(bytes);
    const data = dataOf(parsed);
    expect(parsed.diagnostics).toEqual([]);
    expect(ranges(parsed.regions)).toEqual([
      ['magic', 0, 5], ['version', 6, 7], ['length', 8, 9], ['header', 10, 127], ['payload', 128, 223],
    ]);
    expect(parsed.regions[2].summary).toBe('118 bytes');
    expect(parsed.regions[3].fields).toEqual([
      { key: 'descr', value: '<f4', offset: 20, length: 5 },
      { key: 'fortran_order', value: 'False', offset: 44, length: 5 },
      { key: 'shape', value: '(4, 6)', offset: 60, length: 6 },
    ]);
    expect(data).toMatchObject({
      version: '1.0', descr: '<f4', shape: ['4', '6'], fortran: false,
      preview: { count: 24, size: 4, little: true }, expectedBytes: '96', dataStart: 128,
    });
    const view = new DataView(bytes.buffer);
    expect(tensorValue(view, 128, data.preview!)).toBe('12.5');
    expect(tensorValue(view, 220, data.preview!)).toBe('10');
    expect(parsed.bloat.reduce((sum, r) => sum + r.bytes, 0)).toBe(bytes.length);
  });

  it('disassembles a NumPy-generated object pickle at absolute file offsets', () => {
    const parsed = format.parse(format.samples[1].build());
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'OBJECT_PICKLE', start: 20, end: 23,
    }));
    const { ops } = dataOf(parsed);
    expect(ops.slice(0, 2)).toMatchObject([
      { name: 'PROTO', argument: '4', start: 128, end: 129 },
      { name: 'FRAME', argument: '154', start: 130, end: 138 },
    ]);
    expect(ops.filter(op => op.name === 'STACK_GLOBAL').map(op => [op.start, op.argument])).toEqual([
      [179, 'numpy._core.multiarray._reconstruct'], [199, 'numpy.ndarray'], [230, 'numpy.dtype'],
    ]);
    expect(ops.at(-1)).toMatchObject({ name: 'STOP', start: 292, end: 292 });
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'PICKLE_EXECUTION_OPCODE', start: 211, end: 211,
    }));
    expect(parsed.diagnostics.some(d => d.severity === 'error')).toBe(false);
    for (let i = 1; i < ops.length; i++) expect(ops[i].start).toBe(ops[i - 1].end + 1);

    const partial = parseNpy(format.samples[1].build().subarray(0, 212));
    expect(partial.diagnostics.map(d => d.code)).toContain('TRUNCATED_PICKLE');
    expect(dataOf(partial).ops.at(-1)).toMatchObject({ name: 'REDUCE', start: 211, end: 211 });
  });

  it('accepts v2 four-byte lengths above 64 KiB and v3 UTF-8 field names', () => {
    const long = file(dictionary("'>i2'", '(2,)') + ' '.repeat(65536), [0xff, 0xfe, 0, 17], 2);
    const backing = new Uint8Array(long.length + 11);
    backing.set(long, 7);
    const bytes = backing.subarray(7, 7 + long.length);
    const parsed = parseNpy(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const data = dataOf(parsed);
    expect(parsed.regions[2]).toMatchObject({ start: 8, end: 11 });
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    expect(tensorValue(view, data.dataStart!, data.preview!)).toBe('-2');

    const header = "{'descr': [('温度', '>f4'), ('état', '|u1', (2,))], 'shape': (), 'fortran_order': False}";
    const record = file(header, [0, 0, 0, 0, 1, 1], 3);
    const v3 = parseNpy(record);
    expect(v3.diagnostics).toEqual([]);
    expect(dataOf(v3)).toMatchObject({ shape: [], version: '3.0', expectedBytes: '6' });
    const dims = v3.regions[3].fields!.find(f => f.key === 'shape')!;
    expect(dims.offset).toBe(12 + text(header.split('()')[0]).length);
    expect(dims.length).toBe(2);
  });

  it('handles scalar and empty shapes, multibyte elements, and bytes after a tensor', () => {
    const scalar = parseNpy(file(dictionary("'|u1'", '()'), [42, 99]));
    expect(dataOf(scalar).expectedBytes).toBe('1');
    expect(scalar.diagnostics).toContainEqual(expect.objectContaining({ code: 'TRAILING_BYTES', start: dataOf(scalar).dataStart! + 1 }));
    const empty = parseNpy(file(dictionary("'<f8'", '(3, 0, 5)')));
    expect(dataOf(empty).expectedBytes).toBe('0');
    expect(empty.diagnostics).toEqual([]);
    expect(empty.regions.some(r => r.id === 'payload')).toBe(false);
    for (const [dtype, bytes, expected] of [
      ['<U1', [65, 0, 0, 0], '"A"'], ['>f2', [0xc0, 0], '-2'],
      ['>i8', [0x7f, 255, 255, 255, 255, 255, 255, 255], '9223372036854775807'],
      ['<c8', [0, 0, 128, 63, 0, 0, 0, 192], '1-2j'],
    ] as const) {
      const full = file(dictionary(`'${dtype}'`), bytes);
      const data = dataOf(parseNpy(full));
      expect(tensorValue(new DataView(full.buffer), data.dataStart!, data.preview!)).toBe(expected);
    }
  });

  it('uses exact sizes before any numeric narrowing or preview allocation', () => {
    const fixture = parseNpy(format.samples[2].build());
    expect(dataOf(fixture).expectedBytes).toBe('18446744073709551616');
    expect(fixture.diagnostics.map(d => d.code)).toContain('SHAPE_OVERFLOW');
    const bad = parseNpy(file(dictionary("'<u8'", '(4294967296, 4294967297)')));
    expect(dataOf(bad).expectedBytes).toBe(String(4294967296n * 4294967297n * 8n));
    expect(dataOf(bad).preview).toBeUndefined();
    const dims = bad.regions[3].fields!.find(field => field.key === 'shape')!;
    expect(bad.diagnostics).toContainEqual(expect.objectContaining({
      code: 'SHAPE_OVERFLOW', start: dims.offset, end: dims.offset! + dims.length! - 1,
    }));
    const wrap = parseNpy(file(dictionary("'<f4'", '(65536, 65536)')));
    expect(wrap.diagnostics.map(d => d.code)).toContain('SIZE_OVERFLOW_32');
    expect(dataOf(wrap).preview?.count).toBe(0);
  });

  it('treats opcode-like bytes as operands or raw tensor data according to their framing', () => {
    const blob = [0x43, 5, 0x52, 0x63, 0x62, 0x2e, 0x93, 0x2e];
    for (const dtype of ["'O'", "[('nested', [('label', '|O')])]"]) {
      const parsed = parseNpy(file(dictionary(dtype), blob));
      expect(dataOf(parsed).ops.map(op => op.name)).toEqual(['SHORT_BINBYTES', 'STOP']);
      expect(parsed.diagnostics.map(d => d.code)).toEqual(['OBJECT_PICKLE']);
    }
    const raw = parseNpy(file(dictionary("'|u1'", '(8,)'), blob));
    expect(dataOf(raw).ops).toEqual([]);
    expect(raw.diagnostics).toEqual([]);
  });

  it('detects sensitive global references and stops on malformed instruction boundaries', () => {
    // Standalone reference operands exercise the detector without a call.
    const bytes = file(dictionary("'O'"), text('cbuiltins\neval\n.'));
    const parsed = parseNpy(bytes);
    const base = dataOf(parsed).dataStart!;
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'DANGEROUS_PICKLE_GLOBAL', severity: 'error', start: base, end: bytes.length - 2,
    }));
    for (const [payload, code] of [
      [[0x8e, ...Array(8).fill(0xff)], 'TRUNCATED_PICKLE'],
      [[0x63, 65, 10, 66], 'TRUNCATED_PICKLE'],
      [[0x95, 1, 0, 0, 0, 0, 0, 0, 0, 0x4d, 0, 0], 'TRUNCATED_PICKLE'],
      [[0xff, 0x52], 'UNKNOWN_PICKLE_OPCODE'], [[0x4e, 0x2e, 0x52], 'TRAILING_PICKLE_BYTES'],
      [[...Array(8200).fill(0x4e), 0x2e], 'PICKLE_SCAN_LIMIT'],
    ] as const) {
      const result = parseNpy(file(dictionary("'O'"), payload));
      expect(result.diagnostics.map(d => d.code)).toContain(code);
      expect(dataOf(result).ops.some(op => op.name === 'REDUCE')).toBe(false);
    }
  });

  it('reports malformed dictionaries, versions, lengths and UTF-8', () => {
    for (const header of [
      dictionary("'<f4'", '(1)'), dictionary("'<f4'", '(-1,)'), dictionary("'<f4'", '([1],)'),
      dictionary("'<f4'").replace('True', '1'), dictionary("'|O'") + ' trailing',
      dictionary("'<u1'").replace("'shape':", "'shape': (), 'shape':"),
      "{'descr': call(), 'shape': (), 'fortran_order': False}",
      dictionary('['.repeat(99) + ']'.repeat(99)),
    ]) expect(parseNpy(file(header)).diagnostics.map(d => d.code)).toContain('INVALID_HEADER');
    const invalid = file(dictionary("'|u1'"), [1], 3);
    invalid[14] = 0xff;
    expect(parseNpy(invalid).diagnostics.map(d => d.code)).toContain('INVALID_HEADER');
    invalid.fill(255, 8, 12);
    expect(parseNpy(invalid).diagnostics.map(d => d.code)).toContain('TRUNCATED_HEADER');
    invalid[7] = 9;
    expect(parseNpy(invalid).diagnostics.map(d => d.code)).toContain('UNSUPPORTED_VERSION');
  });

  it('returns bounded regions and diagnostics for every prefix of every fixture', () => {
    for (const sample of format.samples) {
      const full = sample.build();
      for (let n = 0; n <= full.length; n++) {
        const parsed = parseNpy(full.subarray(0, n));
        for (const span of [...parsed.regions, ...dataOf(parsed).ops, ...parsed.diagnostics]) {
          if (n === 0) expect(span.start).toBeUndefined();
          else expect(span.start! >= 0 && span.start! <= span.end! && span.end! < n).toBe(true);
        }
        if (n < full.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });

  it('maps Fortran coordinates to bytes and highlights an element selected from the hex view', () => {
    const bytes = file(dictionary("'>u2'", '(2, 3)'), [0, 1, 0, 2, 0, 3, 0, 4, 0, 5, 0, 6]);
    const parsed = parseNpy(bytes);
    const base = dataOf(parsed).dataStart!;
    const onSelect = vi.fn();
    const ui = render(createElement(format.Lens, {
      bytes, parsed, onSelect, selection: { regionId: 'payload', activeBytes: [base + 7], hoverByte: null },
    }));
    const cell = ui.getByRole('button', { name: 'Element [1, 1] = 4' });
    expect(cell.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(ui.getByRole('button', { name: 'Element [1, 2] = 6' }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'payload', activeBytes: [base + 10, base + 11] });
  });

  it('opens the instruction page containing a selected operand byte', () => {
    const bytes = format.samples[1].build();
    const parsed = parseNpy(bytes);
    const onSelect = vi.fn();
    const ui = render(createElement(format.Lens, {
      bytes, parsed, onSelect, selection: { regionId: 'pickle', activeBytes: [285], hoverByte: null },
    }));
    const operand = ui.getByRole('button', { name: /SHORT_BINUNICODE.*south/ });
    expect(operand.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(operand);
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'pickle', activeBytes: [280, 281, 282, 283, 284, 285, 286] });
  });
});
