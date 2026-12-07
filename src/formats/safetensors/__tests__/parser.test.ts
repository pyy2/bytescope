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
      framed('{"other":{"dtype":"F32","shape":[],"data_offsets":"arbitrary text"}}'),
      framed('{"other":{"dtype":"F32","shape":[],"data_offsets":[true,false]}}'),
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
    expect(data.coverage[0].region.fields?.map(f => [f.value, f.offset, f.length])).toEqual([
      ['0.5', 192, 4], ['-1', 196, 4], ['0.25', 200, 4],
      ['1.5', 204, 4], ['0', 208, 4], ['-0.75', 212, 4],
    ]);
    expect(data.coverage[1].region.fields?.[0]).toEqual({ key: '[0]', value: '0.125', offset: 216, length: 4 });
  });

  it('locates aliasing, unclaimed data, and the declaration extending past EOF', () => {
    const bytes = corrupt.build();
    const parsed = format.parse(bytes);
    const data = parsed.data as ModelData;
    const base = data.dataStart!;
    expect(data).toMatchObject({ coveredBytes: 30, sharedBytes: 4, holeBytes: 8 });
    expect(parsed.diagnostics.map(d => [
      d.code, decoder.decode(bytes.subarray(d.start, d.end! + 1)), d.start, d.end,
    ])).toEqual([
      ['AUTO_MAP_HOOK', expect.stringContaining('"auto_map"'), expect.any(Number), expect.any(Number)],
      ['OUT_OF_BOUNDS', '[36,40]', expect.any(Number), expect.any(Number)],
      ['BUFFER_OVERLAP', expect.any(String), base + 20, base + 23],
      ['BUFFER_HOLE', expect.any(String), base + 28, base + 35],
      ['EMBEDDED_SIGNATURE', '\x7fELF', base + 29, base + 32],
      ['EMBEDDED_SIGNATURE', expect.any(String), base + 34, base + 35],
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
      expect(() => format.detect(bytes, sample.fileName)).not.toThrow();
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

describe('checkpoint audit', () => {
  it.each([
    [100_000_000n, 'TRUNCATED_HEADER'],
    [100_000_001n, 'HEADER_TOO_LARGE'],
    [(1n << 64n) - 1n, 'HEADER_TOO_LARGE'],
  ])('checks the declared length %s before decoding JSON', (size, code) => {
    const bytes = framed('{}');
    new DataView(bytes.buffer).setBigUint64(0, size, true);
    const parsed = format.parse(bytes);
    expect(parsed.data).toMatchObject({ headerSize: String(size), dataStart: null });
    expect(parsed.diagnostics).toMatchObject([{ code, start: 0, end: 7 }]);
    expect(format.detect(bytes, 'large.safetensors')).toBe(false);
  });

  it('recognizes complete signatures only inside one unclaimed run', () => {
    const bytes = framed('{"owned":{"dtype":"U8","shape":[6],"data_offsets":[2,8]}}', 19);
    const base = bytes.length - 19;
    bytes.set([
      0x7f, 0x45, 0x4c, 0x46, 0x80, 5, 0, 0x4d, 0x5a, 0x80, 1,
      0, 0x61, 0x73, 0x6d, 0x80, 5, 0x4d, 0x5a,
    ], base);
    const hits = format.parse(bytes).diagnostics.filter(d => d.code === 'EMBEDDED_SIGNATURE');
    expect(hits.map(d => [d.start! - base, d.end! - base]).sort((a, b) => a[0] - b[0])).toEqual([
      [11, 14], [15, 16], [17, 18],
    ]);
  });

  it('bounds evidence volume for repeated markers without missing another signature type', () => {
    const bytes = framed('{}', 1000);
    for (let i = 10; i < bytes.length; i += 2) bytes.set([0x80, 2], i);
    bytes.set([0x4d, 0x5a], bytes.length - 2);
    expect(format.parse(bytes).diagnostics.filter(d => d.code === 'EMBEDDED_SIGNATURE')).toHaveLength(2);
  });

  it('finds a serialized auto_map key without treating prose or tensor names as hooks', () => {
    const config = JSON.stringify({ model: { auto_map: { AutoConfig: 'custom.LinearConfig' } } });
    const bytes = framed(JSON.stringify({
      __metadata__: { note: 'Documentation mentions auto_map', config },
      auto_map: { dtype: 'U8', shape: [], data_offsets: [0, 1] },
    }), 1);
    const { diagnostics } = format.parse(bytes);
    expect(diagnostics).toMatchObject([{ code: 'AUTO_MAP_HOOK', severity: 'warning' }]);
    const [hit] = diagnostics;
    expect(decoder.decode(bytes.subarray(hit.start, hit.end! + 1))).toBe('"config":' + JSON.stringify(config));
    expect(format.detect(bytes)).toBe(true);
  });

  it('audits hook metadata even when a sibling value violates the metadata schema', () => {
    const meta = '{"__metadata__":{"n":42,"auto_map":{"AutoModel":"custom.LinearModel"}}}';
    expect(format.parse(framed(meta)).diagnostics.map(d => d.code)).toEqual([
      'INVALID_METADATA', 'INVALID_METADATA', 'AUTO_MAP_HOOK',
    ]);
  });

  it('returns the exact evidence byte from the scorecard and follows an outside selection', () => {
    const bytes = corrupt.build();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const base = (parsed.data as ModelData).dataStart!;
    const props = { bytes, parsed, onSelect, selection: { regionId: null, activeBytes: [], hoverByte: base + 35 } };
    const view = render(createElement(format.Lens, props));
    const pickle = view.getByRole('button', { name: /pickle protocol 4 signature/ });
    expect(pickle.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pickle);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'buffer-28', activeBytes: [base + 34] });
    fireEvent.click(view.getByRole('button', { name: 'Length byte 7' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'length', activeBytes: [7] });
    const oversized = format.samples[2].build();
    view.rerender(createElement(format.Lens, { ...props, bytes: oversized, parsed: format.parse(oversized) }));
    expect(view.getByText('0/5 clear')).toBeDefined();
    expect(view.getAllByText('Unchecked')).toHaveLength(4);
    view.unmount();
  });
});

describe('binary element previews', () => {
  it.each([
    ['F16', [0x00, 0xbc], '-1'],
    ['F16', [0x01, 0x00], String(2 ** -24)],
    ['F16', [0x00, 0x80], '-0'],
    ['F16', [0x00, 0x7c], 'Infinity'],
    ['BF16', [0x80, 0x3f], '1'],
    ['BF16', [0xff, 0x7f], 'NaN'],
    ['I64', [0x01, 0, 0, 0, 0, 0, 0, 0x80], '-9223372036854775807'],
    ['U64', new Array(8).fill(0xff), '18446744073709551615'],
    ['C64', [0, 0, 0x80, 0x3f, 0, 0, 0, 0xc0], '(1, -2i)'],
  ] satisfies [string, number[], string][])('decodes %s bytes %j', (dtype, raw, value) => {
    const header = { x: { dtype, shape: [], data_offsets: [0, raw.length] } };
    const bytes = framed(JSON.stringify(header), raw.length);
    const start = bytes.length - raw.length;
    bytes.set(raw, start);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.at(-1)?.fields).toEqual([{ key: '[0]', value, offset: start, length: raw.length }]);
  });

  it('previews complete, aligned elements within an exclusive run after an alias', () => {
    const bytes = framed(JSON.stringify({
      vector: { dtype: 'U16', shape: [12], data_offsets: [0, 24] },
      alias: { dtype: 'U8', shape: [2], data_offsets: [1, 3] },
    }), 24);
    const { coverage, dataStart } = format.parse(bytes).data as ModelData;
    expect(coverage[0].region.fields).toEqual([]);
    expect(coverage[1].region.fields).toBeUndefined();
    expect(coverage[2].region.fields).toHaveLength(8);
    expect(coverage[2].region.fields![0]).toMatchObject({ key: '[2]', offset: dataStart! + 4, length: 2 });
  });
});
