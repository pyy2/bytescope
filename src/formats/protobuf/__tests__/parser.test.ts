import { createElement } from 'react';
import { render, fireEvent } from '@testing-library/react';
import type { SelectionState } from '../../../core/types';
import { ProtobufLens } from '../Lens';
import { describe, expect, it } from 'vitest';
import { detectProtobuf, parseProtobuf } from '../parser';
import { protobufSamples } from '../sample';

const [healthy, forensic] = protobufSamples;

describe('Protobuf Wire detection', () => {
  it('recognizes complete wire streams and uses extensions to identify single fields', () => {
    expect(detectProtobuf(healthy.build())).toBe(true);
    expect(detectProtobuf(forensic.build(), forensic.fileName)).toBe(true);
    const single = Uint8Array.of(8, 150, 1);
    expect(detectProtobuf(single, 'record.PB')).toBe(true);
    expect(detectProtobuf(single, 'record.binpb')).toBe(true);
    expect(detectProtobuf(single)).toBe(false);
    expect(detectProtobuf(Uint8Array.of(8, 1, 18, 3, 1), 'short.pb')).toBe(false);
    expect(detectProtobuf(new Uint8Array(), 'empty.pb')).toBe(false);
    expect(detectProtobuf(new TextEncoder().encode('Hello world'))).toBe(false);
  });

  it('rejects foreign signatures, including a PDF prefix that also frames as Protobuf', () => {
    for (const signature of [
      [137, 80, 78, 71, 13, 10, 26, 10], [0, 97, 115, 109], [127, 69, 76, 70],
      [80, 75, 5, 6], [80, 75, 3, 4], [80, 75, 7, 8, 8, 0],
      [...new TextEncoder().encode('%PDF-'), 8, 1], new TextEncoder().encode('SQLite format 3\0'),
    ]) {
      expect(detectProtobuf(new Uint8Array(signature), 'sample.dat')).toBe(false);
    }
  });
});

describe('wire decoding', () => {
  it('reads the telemetry fields from exact inclusive spans in a nonzero-offset view', () => {
    const original = healthy.build();
    const storage = new Uint8Array(original.length + 4);
    storage.set(original, 3);
    const file = parseProtobuf(storage.subarray(3, 3 + original.length));
    expect(file.diagnostics).toEqual([]);
    expect(file.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['#1 · Varint', 0, 2], ['#2 · Length-delimited', 3, 9], ['#3 · Varint', 10, 11],
      ['#4 · Fixed32', 12, 16], ['#5 · Fixed64', 17, 25],
    ]);
    const values = file.regions.flatMap(r => r.fields ?? [])
      .filter(f => !['Field number', 'Wire type'].includes(f.key))
      .map(f => [f.key, f.value, f.offset, f.length]);
    expect(values).toEqual([
      ['Unsigned', '150', 1, 2], ['ZigZag candidate', '75', 1, 2],
      ['Length', '5', 4, 1], ['Payload', 'Possible UTF-8: "ridge"', 5, 5],
      ['Unsigned', '13', 11, 1], ['ZigZag candidate', '-7', 11, 1],
      ['Unsigned', '1101266944', 13, 4], ['Float candidate', '20.5', 13, 4],
      ['Unsigned', '4632022585494732800', 18, 8], ['Double candidate', '48.5', 18, 8],
    ]);
  });

  it('decodes a padded counter and locates every byte of the redundant encoding', () => {
    const file = parseProtobuf(forensic.build());
    expect(file.diagnostics).toMatchObject([{ severity: 'warning', code: 'PADDED_VARINT', start: 1, end: 10 }]);
    expect(file.regions.map(r => r.summary)).toEqual(['1', 'Possible UTF-8: "east"']);
  });

  it('keeps all 64 value bits and supports the maximum field number', () => {
    const file = parseProtobuf(Uint8Array.of(
      0xf8, 0xff, 0xff, 0xff, 0x0f, ...Array(9).fill(0xff), 1,
    ));
    expect(file.diagnostics).toEqual([]);
    expect(file.regions[0]).toMatchObject({ name: '#536870911 · Varint', summary: '18446744073709551615' });
    expect(file.regions[0].fields?.at(-1)?.value).toBe('-9223372036854775808');
  });

  it('preserves empty and opaque byte strings', () => {
    const file = parseProtobuf(Uint8Array.of(10, 0, 10, 2, 0xc0, 0xff));
    expect(file.diagnostics).toEqual([]);
    expect(file.regions.map(r => r.summary)).toEqual(['Empty payload', 'Bytes: c0 ff']);
  });

  it.each([
    [[0], 'INVALID_FIELD_NUMBER'], [[11], 'UNSUPPORTED_WIRE_TYPE'], [[14], 'UNSUPPORTED_WIRE_TYPE'],
    [[8, 0x80], 'TRUNCATED_VARINT'], [[8, ...Array(9).fill(0xff), 2], 'VARINT_OVERFLOW'],
    [[10, 0xff, 0xff, 0xff, 0xff, 15], 'LENGTH_OVERFLOW'], [[10, 5, 1], 'TRUNCATED_PAYLOAD'],
    [[13, 1, 2, 3], 'TRUNCATED_FIXED'],
  ] as const)('reports invalid frame %j', (input, code) => {
    const bytes = Uint8Array.from(input);
    expect(parseProtobuf(bytes).diagnostics[0]).toMatchObject({ severity: 'error', code });
    expect(detectProtobuf(bytes, 'test.pb')).toBe(false);
  });

  it('keeps every region and diagnostic inside each fixture prefix', () => {
    for (const fixture of protobufSamples) {
      const bytes = fixture.build();
      for (let n = 0; n <= bytes.length; n++) {
        const parsed = parseProtobuf(bytes.subarray(0, n));
        expect(parsed.bloat.reduce((sum, r) => sum + r.bytes, 0)).toBe(n);
        for (const span of [...parsed.regions, ...parsed.diagnostics]) {
          expect(span.start).toBeGreaterThanOrEqual(0);
          expect(span.end).toBeGreaterThanOrEqual(span.start!);
          expect(span.end).toBeLessThan(n);
        }
      }
    }
  });
});

it('synchronizes the field diagram with byte selections in both directions', () => {
  const bytes = healthy.build();
  const parsed = parseProtobuf(bytes);
  const initial: SelectionState = { activeBytes: [7], regionId: null, hoverByte: null };
  let selected: Partial<SelectionState> = {};
  const props = { bytes, parsed, selection: initial, onSelect: (next: Partial<SelectionState>) => { selected = next; } };
  const lens = render(createElement(ProtobufLens, props));
  expect(lens.getByRole('button', { name: /#2 · Length-delimited/ }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(lens.getByRole('button', { name: 'Length 1 B' }));
  expect(selected).toEqual({ regionId: 'field-3', activeBytes: [4] });

  lens.rerender(createElement(ProtobufLens, {
    ...props, selection: { ...initial, regionId: 'field-12', activeBytes: [15] },
  }));
  fireEvent.click(lens.getByRole('button', { name: 'Value 4 B' }));
  expect(selected).toEqual({ regionId: 'field-12', activeBytes: [13] });
});
