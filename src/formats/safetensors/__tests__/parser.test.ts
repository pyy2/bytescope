import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import type { ModelData } from '../parser';

const [clean, corrupt] = format.samples;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function framed(header: string, dataLength = 0) {
  const json = encoder.encode(header);
  const bytes = new Uint8Array(8 + json.length + dataLength);
  new DataView(bytes.buffer).setBigUint64(0, BigInt(json.length), true);
  bytes.set(json, 8);
  return bytes;
}

describe('SafeTensors detection and framing', () => {
  it('recognizes models from structure, and named checkpoints with damaged payloads', () => {
    expect(format.detect(clean.build())).toBe(true);
    expect(format.detect(clean.build(), 'weights.bin')).toBe(true);
    expect(format.detect(corrupt.build(), 'damaged.SAFETENSORS')).toBe(true);
    expect(format.detect(framed('{}'), 'empty.safetensors')).toBe(true);
    const reversed = framed('{"weight":{"dtype":"F32","shape":[],"data_offsets":[4,0]}}', 4);
    expect(format.detect(reversed, 'bad-offsets.safetensors')).toBe(true);
    expect(format.detect(reversed, 'unknown.bin')).toBe(false);
  });

  it('rejects arbitrary JSON, inconsistent lengths and bad UTF-8 even with the extension', () => {
    const invalidUtf8 = clean.build();
    invalidUtf8[11] = 0xff;
    const oversized = clean.build();
    new DataView(oversized.buffer).setBigUint64(0, 2n ** 63n, true);
    for (const bytes of [
      encoder.encode('{"dtype":"F32"}'), framed('[]'), framed('{"other":true}'),
      framed('{"other":{"dtype":"text","shape":[],"data_offsets":[0,0]}}'),
      framed(' {"x":1}'), framed('{}{}'), clean.build().subarray(0, 44), oversized, invalidUtf8,
    ]) {
      expect(format.detect(bytes, 'weights.safetensors')).toBe(false);
      expect(format.detect(bytes)).toBe(false);
    }
    expect(format.parse(oversized).regions[0].fields?.[0].value).toBe('9223372036854775808');
  });

  it('rejects PNG, SQLite, WASM, PDF, ZIP and ELF signatures', () => {
    for (const magic of ['\x89PNG', 'SQLite format 3\0', '\0asm', '%PDF-', 'PK\x03\x04', '\x7fELF']) {
      const bytes = clean.build();
      bytes.set(Array.from(magic, c => c.charCodeAt(0)));
      expect(format.detect(bytes, 'other.bin')).toBe(false);
    }
  });
});

describe('tensor storage map', () => {
  it('decodes exact file, field and payload offsets relative to a nonzero-offset input view', () => {
    const bytes = clean.build();
    const backing = new Uint8Array(bytes.length + 10);
    backing.set(bytes, 5);
    const parsed = format.parse(backing.subarray(5, 5 + bytes.length));
    const data = parsed.data as ModelData;
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['Header length', 0, 7], ['JSON header', 8, 191],
      ['linear.weight', 192, 215], ['linear.bias', 216, 223],
    ]);
    expect(parsed.regions[0].fields).toEqual([{ key: 'header_size', value: '184', offset: 0, length: 8 }]);
    expect(parsed.regions[1].children?.map(r => [r.name, r.start, r.end])).toEqual([
      ['Model metadata', 9, 55], ['linear.weight', 57, 123], ['linear.bias', 125, 188],
    ]);
    expect(data.tensors.map(t => [t.dtype, t.shape, t.offsets])).toEqual([
      ['F32', [2, 3], [0, 24]], ['F32', [2], [24, 32]],
    ]);
    expect(data.tensors[0].descriptor.fields).toEqual([
      { key: 'dtype', value: '"F32"', offset: 82, length: 5 },
      { key: 'shape', value: '[2,3]', offset: 96, length: 5 },
      { key: 'data_offsets', value: '[0,24]', offset: 117, length: 6 },
    ]);
    expect(data).toMatchObject({ dataStart: 192, coveredBytes: 32, sharedBytes: 0, holeBytes: 0 });
    expect(new DataView(bytes.buffer).getFloat32(216, true)).toBe(0.125);
  });

  it('locates aliasing, unclaimed data, and the declaration extending past EOF', () => {
    const bytes = corrupt.build();
    const parsed = format.parse(bytes);
    const data = parsed.data as ModelData;
    const base = data.dataStart!;
    expect(data).toMatchObject({ coveredBytes: 30, sharedBytes: 4, holeBytes: 4 });
    expect(parsed.diagnostics.map(d => [
      d.code, decoder.decode(bytes.subarray(d.start, d.end! + 1)), d.start, d.end,
    ])).toEqual([
      ['OUT_OF_BOUNDS', '[32,36]', expect.any(Number), expect.any(Number)],
      ['BUFFER_OVERLAP', expect.any(String), base + 20, base + 23],
      ['BUFFER_HOLE', expect.any(String), base + 28, base + 31],
    ]);
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(bytes.length);
  });

  it('audits intervals in physical order including leading, internal and trailing gaps', () => {
    const tensor = (start: number, end: number) => ({ shape: [end - start], dtype: 'U8', data_offsets: [start, end] });
    const header = JSON.stringify({ inner: tensor(4, 5), last: tensor(10, 12), outer: tensor(1, 8) });
    const parsed = format.parse(framed(header, 13));
    const data = parsed.data as ModelData;
    expect(data.coverage.map(r => [r.kind, r.region.end - r.region.start + 1])).toEqual([
      ['hole', 1], ['single', 3], ['overlap', 1], ['single', 3], ['hole', 2], ['single', 2], ['hole', 1],
    ]);
  });

  it('handles multibyte and escaped names, empty tensors, packed dtypes, and scalars', () => {
    const name = 'β"{}';
    const header = JSON.stringify({
      [name]: { dtype: 'F4', shape: [2], data_offsets: [0, 1] },
      empty: { dtype: 'F32', shape: [100, 0], data_offsets: [1, 1] },
      scalar: { dtype: 'BOOL', shape: [], data_offsets: [1, 2] },
    });
    const bytes = framed(header, 2);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    const { tensors, coverage } = parsed.data as ModelData;
    expect(tensors[0].name).toBe(name);
    const field = tensors[0].descriptor.fields![2];
    expect(decoder.decode(bytes.subarray(field.offset, field.offset! + field.length!))).toBe('[0,1]');
    expect(coverage).toHaveLength(2);
  });

  it.each([
    ['{"x":null,"x":{}}', 'DUPLICATE_NAME'],
    ['{"__metadata__":{"key":"one","key":"two"}}', 'DUPLICATE_FIELD'],
    ['{}\n', 'INVALID_PADDING'],
    ['{"x":{"dtype":"U8","shape":[1.0000000000000001],"data_offsets":[0,1]}}', 'INVALID_SHAPE'],
    ['{"x":{"dtype":"U8","shape":[0],"data_offsets":[0,1e-999]}}', 'INVALID_OFFSETS'],
    ['{"x":{"dtype":"F32","shape":[0,9007199254740991,9007199254740991],"data_offsets":[0,0]}}', 'SIZE_MISMATCH'],
    ['{"x":{"dtype":"U8","dtype":"I8","shape":[0],"data_offsets":[0,0]}}', 'DUPLICATE_FIELD'],
    ['{"x":null}', 'INVALID_DESCRIPTOR'],
    ['{"__metadata__":{"epochs":4}}', 'INVALID_METADATA'],
    ['{"x":{"dtype":"constructor","shape":[],"data_offsets":[0,0]}}', 'INVALID_DTYPE'],
    ['{"x":{"dtype":"U8","shape":[-1],"data_offsets":[0,0]}}', 'INVALID_SHAPE'],
    ['{"x":{"dtype":"U8","shape":[1],"data_offsets":[1,0]}}', 'INVALID_OFFSETS'],
    ['{"x":{"dtype":"U8","shape":[1],"data_offsets":[0,9007199254740992]}}', 'INVALID_OFFSETS'],
    ['{"x":{"dtype":"F32","shape":[9007199254740991,9007199254740991],"data_offsets":[0,0]}}', 'SIZE_MISMATCH'],
    ['{"x":{"dtype":"F4","shape":[1],"data_offsets":[0,1]}}', 'SIZE_MISMATCH'],
  ])('diagnoses %s', (json, code) => {
    const parsed = format.parse(framed(json));
    expect(parsed.diagnostics.map(d => d.code)).toContain(code);
  });

  it('diagnoses an empty tensor placed inside a nonempty tensor', () => {
    const bytes = framed(JSON.stringify({
      full: { dtype: 'U8', shape: [4], data_offsets: [0, 4] },
      empty: { dtype: 'U8', shape: [0], data_offsets: [2, 2] },
    }), 4);
    expect(format.parse(bytes).diagnostics.map(d => d.code)).toEqual(['INVALID_OFFSETS']);
  });

  it.each(format.samples)('returns bounded regions and diagnostics for every prefix of $fileName', sample => {
    const all = sample.build();
    for (let length = 0; length <= all.length; length++) {
      const bytes = all.subarray(0, length);
      const parsed = format.parse(bytes);
      if (length < all.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      for (const span of [...flattenRegions(parsed.regions), ...parsed.diagnostics]) {
        if (length === 0) {
          expect(span.start).toBeUndefined();
          continue;
        }
        expect(span.start).toBeGreaterThanOrEqual(0);
        expect(span.end).toBeGreaterThanOrEqual(span.start!);
        expect(span.end).toBeLessThan(length);
      }
    }
  });
});

it('links tensor descriptors and coverage selections to the hex view in both directions', () => {
  const bytes = clean.build();
  const parsed = format.parse(bytes);
  const props = {
    bytes, parsed, onSelect: vi.fn(),
    selection: { regionId: null, activeBytes: [220], hoverByte: null },
  };
  const view = render(createElement(format.Lens, props));
  expect(view.getByRole('button', { name: 'Select linear.bias descriptor' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(view.getByRole('button', { name: 'Select linear.weight descriptor' }));
  expect(props.onSelect).toHaveBeenLastCalledWith({ regionId: 'descriptor-0', activeBytes: [57] });
  fireEvent.click(view.getByRole('button', { name: 'Select linear.weight payload' }));
  expect(props.onSelect).toHaveBeenLastCalledWith({ regionId: 'buffer-0', activeBytes: [192] });
  fireEvent.keyDown(view.getByRole('button', { name: /linear.bias occupies/ }), { key: 'Enter' });
  expect(props.onSelect).toHaveBeenLastCalledWith({ regionId: 'buffer-24', activeBytes: [216] });
});
