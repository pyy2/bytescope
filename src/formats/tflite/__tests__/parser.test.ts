import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import type { ModelData } from '../parser';
import type { ParsedFile } from '../../../core/types';

const [canonical, forensic] = format.samples;
const graphId = 'model/SubGraph0';
const valid = () => canonical.build();

function region(parsed: ParsedFile, id: string) {
  const result = parsed.regions.find(r => r.id === id);
  if (!result) throw new Error('Missing region ' + id);
  return result;
}

function view(bytes: Uint8Array) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

describe('TFL3 model dissector', () => {
  it('requires TFL3 at bytes 4–7 regardless of filename', () => {
    expect(format.detect(valid(), 'model.bin')).toBe(true);
    expect(format.detect(valid().subarray(0, 8))).toBe(true);
    for (const bytes of [new Uint8Array(12), valid().subarray(0, 7), valid().subarray(4),
      Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0)]) {
      expect(format.detect(bytes, 'model.tflite')).toBe(false);
    }
    const bytes = valid();
    bytes[7] = 0x32;
    expect(format.detect(bytes)).toBe(false);
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'INVALID_IDENTIFIER', start: 4, end: 7 });
  });

  it('follows vtable slots, offset vectors and default fields in a nonzero-offset view', () => {
    const file = valid();
    const backing = new Uint8Array(file.length + 13);
    backing.set(file, 7);
    const bytes = backing.subarray(7, 7 + file.length);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(region(parsed, 'model/vtable')).toMatchObject({ start: 8, end: 21 });
    expect(region(parsed, 'model/vtable').fields).toContainEqual({ key: 'buffers', value: '+20', offset: 20, length: 2 });
    expect(region(parsed, 'model')).toMatchObject({ start: 24, end: 47 });
    expect(region(parsed, 'model').fields).toContainEqual({ key: 'version', value: '3', offset: 28, length: 4 });
    expect(region(parsed, 'model/operator_codes')).toMatchObject({ start: 48, end: 59 });
    expect(region(parsed, graphId)).toMatchObject({ start: 152, end: 175 });
    expect(region(parsed, graphId + '/Tensor1')).toMatchObject({ start: 296, end: 311 });
    expect(region(parsed, graphId + '/Operator0/inputs')).toMatchObject({ start: 464, end: 475 });
    const bias = region(parsed, 'model/Buffer1/Inline data');
    expect(bias).toMatchObject({ start: 576, end: 579 });
    expect(view(bytes).getFloat32(bias.start, true)).toBe(0.25);
    expect(parsed.bloat[0].bytes).toBe(4);

    const data = parsed.data as ModelData;
    expect(data.version).toBe(3);
    expect(data.codes.map(c => [c.builtin, c.version])).toEqual([[0, 1], [19, 1]]);
    expect(data.bufferCount).toBe(2);
    const [graph] = data.graphs;
    expect(graph).toMatchObject({ name: 'main', inputs: [0], outputs: [3] });
    expect(graph.tensors.map(t => [t.name, t.type, t.shape, t.buffer])).toEqual([
      ['signal', 'FLOAT32', [1], 0], ['bias', 'FLOAT32', [1], 1],
      ['shifted', 'FLOAT32', [1], 0], ['output', 'FLOAT32', [1], 0],
    ]);
    expect(graph.operators.map(o => [o.name, o.inputs, o.outputs])).toEqual([
      ['ADD', [0, 1], [2]], ['RELU', [2], [3]],
    ]);
  });

  it('reports delegate dispatch and incomplete inline storage independently', () => {
    const bytes = forensic.build();
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'FLEX_OPERATOR', severity: 'warning', start: 128, end: 131 }),
      expect.objectContaining({ code: 'VECTOR_OUT_OF_BOUNDS', severity: 'error', start: 588, end: 591 }),
    ]));
    expect((parsed.data as ModelData).graphs[0].operators[1].name).toBe('FlexIdentity');
    const custom = region(parsed, 'model/OperatorCode1/custom_code');
    bytes[custom.start + 4] = 0x58;
    expect(format.parse(bytes).diagnostics.some(d => d.code === 'CUSTOM_OPERATOR')).toBe(true);
  });

  it('distinguishes forward shared vtables from invalid signed displacements', () => {
    const bytes = valid();
    const dv = view(bytes);
    // Tensors 0 and 2 have the same layout. Reuse tensor 2's later vtable.
    dv.setInt32(248, 248 - 330, true);
    const shared = format.parse(bytes);
    expect(shared.diagnostics).toEqual([expect.objectContaining({ code: 'FORWARD_VTABLE', severity: 'info', start: 248 })]);
    expect((shared.data as ModelData).graphs[0].tensors[0].name).toBe('signal');
    for (const distance of [-4096, 4096, 0]) {
      dv.setInt32(248, distance, true);
      const partial = format.parse(bytes);
      expect(partial.diagnostics).toContainEqual(expect.objectContaining({ code: 'INVALID_VTABLE_POINTER', start: 248, end: 251 }));
      expect((partial.data as ModelData).graphs[0].tensors.map(t => t.index)).toEqual([1, 2, 3]);
    }
  });

  it('rejects invalid in-object fields, oversized vectors and out-of-range graph indices', () => {
    const bytes = valid();
    const dv = view(bytes);
    dv.setUint16(12, 24, true); // Version would begin one byte past the model body.
    dv.setUint32(312, 0xffffffff, true);
    dv.setInt32(468, -1, true); // Optional operator input.
    dv.setInt32(472, 4, true);
    const diagnostics = format.parse(bytes).diagnostics;
    expect(diagnostics).toContainEqual(expect.objectContaining({ code: 'INVALID_FIELD_OFFSET', start: 12, end: 13 }));
    expect(diagnostics).toContainEqual(expect.objectContaining({ code: 'VECTOR_OUT_OF_BOUNDS', start: 312, end: 315 }));
    expect(diagnostics.filter(d => d.code === 'INVALID_TENSOR_INDEX')).toEqual([expect.objectContaining({ start: 472 })]);
  });

  it('checks external storage with exact uint64 arithmetic before converting offsets', () => {
    const bytes = new Uint8Array(640);
    bytes.set(valid());
    const dv = view(bytes);
    // A Buffer table with ulong offset and size in place of the inline buffer.
    dv.setUint32(96, 600 - 96, true);
    dv.setUint16(584, 10, true);
    dv.setUint16(586, 24, true);
    dv.setUint16(590, 8, true);
    dv.setUint16(592, 16, true);
    dv.setInt32(600, 16, true);
    dv.setBigUint64(608, 636n, true);
    dv.setBigUint64(616, 4n, true);
    const exact = format.parse(bytes);
    expect(exact.diagnostics).toEqual([]);
    expect(region(exact, 'model/Buffer1/External data')).toMatchObject({ start: 636, end: 639 });
    dv.setBigUint64(616, 5n, true);
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'BUFFER_OUT_OF_BOUNDS', start: 608 });
    dv.setBigUint64(608, (1n << 64n) - 1n, true);
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'BUFFER_RANGE_OVERFLOW', start: 608 });
  });

  it('keeps every region, diagnostic and decoded field within each truncated view', () => {
    for (const sample of format.samples) {
      const full = sample.build();
      for (let length = 0; length <= full.length; length++) {
        const bytes = full.subarray(0, length);
        const parsed = format.parse(bytes);
        const validRange = (start: number, end: number) => start >= 0 && start <= end && end < length;
        expect(parsed.regions.every(r => validRange(r.start, r.end) && r.fields?.every(f =>
          f.offset === undefined || validRange(f.offset, f.offset + (f.length ?? 1) - 1)))).toBe(true);
        expect(parsed.diagnostics.every(d => d.start === undefined || validRange(d.start, d.end!))).toBe(true);
        if (length < full.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('operator pipeline selection', () => {
  afterEach(cleanup);

  it('links tensor nodes to bytes, and hex selections to operator nodes and vtable slots', () => {
    const bytes = valid();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    function lens(id: string, offset: number) {
      return createElement(format.Lens, {
        bytes, parsed, onSelect, selection: { regionId: id, activeBytes: [offset], hoverByte: null },
      });
    }
    const ui = render(lens('header', 4));
    fireEvent.click(ui.getByRole('button', { name: /^bias, / }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: graphId + '/Tensor1', activeBytes: [296] });
    ui.rerender(lens(graphId + '/Operator1/inputs', 524));
    expect(ui.getByRole('button', { name: /^RELU, / }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(ui.getByRole('button', { name: 'Operator [1] vtable' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: graphId + '/Operator1/vtable', activeBytes: [492] });
    ui.rerender(lens('model/vtable', 8));
    fireEvent.click(ui.getByRole('button', { name: /0x000C version/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'model/vtable', activeBytes: [12, 13] });
  });
});
