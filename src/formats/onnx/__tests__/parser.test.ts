import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import type { SelectionState } from '../../../core/types';
import { format } from '../index';
import type { OnnxData } from '../parser';

const [clean, forensic] = format.samples;
const ascii = (text: string) => Array.from(new TextEncoder().encode(text));

// Short, independent wire fragments for individual fields. None need an ONNX runtime.
function field(tag: number, body: number[]) {
  if (body.length >= 128 || tag >= 16) throw new Error('Expected short test field');
  return [tag * 8 + 2, body.length, ...body];
}

function tensor(fields: number[]) {
  return Uint8Array.from(field(7, field(5, fields)));
}

describe('ONNX identification', () => {
  it('accepts a framed model in arbitrary field order and a damaged .onnx specimen', () => {
    const bytes = clean.build();
    expect(format.detect(bytes, 'anonymous.pb')).toBe(true);
    expect(format.detect(Uint8Array.from([...bytes.subarray(137), ...bytes.subarray(0, 137)]))).toBe(true);
    expect(format.detect(bytes.subarray(0, 3), 'partial.ONNX')).toBe(true);
  });

  it('requires positive versions and recognizable, well-framed graph contents for sniffing', () => {
    const bytes = clean.build();
    const ir = [8, 9];
    const graph = field(7, field(2, ascii('G')));
    const imports = field(8, [16, 18]);
    for (const invalid of [
      [], ir, [...graph, ...imports], [...ir, ...imports], [...ir, ...graph],
      [8, 0, ...graph, ...imports], [...ir, ...graph, ...field(8, [16, 0])],
      [...ir, ...field(7, []), ...imports], [...ir, ...field(7, [18, 7, 65]), ...imports],
      [...ir, ...field(7, [8, 1]), ...imports], [...ir, ...graph, ...field(8, [18, 1, 1])],
      [...bytes, 0], [...bytes, 0x10, 0x80],
    ]) {
      expect(format.detect(Uint8Array.from(invalid), 'model.bin')).toBe(false);
    }
  });

  it.each([
    ['PNG', [137, 80, 78, 71, 13, 10, 26, 10]], ['ZIP', [80, 75, 3, 4]],
    ['empty ZIP', [80, 75, 5, 6]], ['SQLite', ascii('SQLite format 3\0')],
    ['WASM', [0, 97, 115, 109]], ['PDF', ascii('%PDF-')], ['ELF', [127, 69, 76, 70]],
  ])('rejects %s signatures even with the ONNX extension', (_, header) => {
    const bytes = Uint8Array.from([...header as number[], ...clean.build()]);
    expect(format.detect(bytes)).toBe(false);
    expect(format.detect(bytes, 'renamed.onnx')).toBe(false);
  });
});

describe('ONNX wire dissection', () => {
  it('decodes the canonical model at offsets relative to the supplied view', () => {
    const backing = new Uint8Array(clean.build().length + 20);
    backing.set(clean.build(), 7);
    const parsed = format.parse(backing.subarray(7, backing.length - 13));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['ir_version', 0, 1], ['producer_name', 2, 12], ['graph', 13, 136], ['opset_import', 137, 140],
    ]);
    const data = parsed.data as OnnxData;
    expect(data).toMatchObject({ irVersion: '9', producer: 'ByteScope', graphName: 'biased_relu', opsets: ['ai.onnx v18'] });
    expect(data.items.map(i => [i.kind, i.label, i.region.start, i.region.end])).toEqual([
      ['Operator', 'Add', 15, 41], ['Operator', 'Relu', 42, 67], ['Initializer', 'bias', 81, 102],
      ['Input', 'x', 103, 119], ['Output', 'y', 120, 136],
    ]);
    expect(data.items[0]).toMatchObject({ inputs: ['x', 'bias'], outputs: ['z'] });
    expect(data.items[1]).toMatchObject({ inputs: ['z'], outputs: ['y'] });
    expect(data.items.slice(2).map(i => i.detail)).toEqual(['FLOAT [2]', 'FLOAT [2]', 'FLOAT [2]']);
    const regions = flattenRegions(parsed.regions);
    expect(regions.find(r => r.name === 'raw_data')?.fields).toEqual([
      { key: 'raw_data', value: '8 bytes', offset: 95, length: 8 },
    ]);
    expect(regions.find(r => r.name === 'op_type')?.fields?.[0]).toEqual({
      key: 'op_type', value: 'Add', offset: 39, length: 3,
    });
  });

  it('locates the custom opset, operator domain, and incomplete initializer', () => {
    const bytes = forensic.build();
    const { diagnostics } = format.parse(bytes);
    expect(diagnostics.map(d => d.code)).toEqual(['CUSTOM_OP_DOMAIN', 'RAW_DATA_TRUNCATED', 'CUSTOM_OP_DOMAIN']);
    expect(diagnostics[1].message).toContain('requires 8 bytes, raw_data contains 4');
    for (const issue of [diagnostics[0], diagnostics[2]]) {
      expect(new TextDecoder().decode(bytes.subarray(issue.start, issue.end! + 1))).toBe('local.experimental');
    }
  });

  it.each([
    ['../mock.bin', true], ['weights/../mock.bin', true], ['weights\\..\\mock.bin', true],
    ['/mock.bin', true], ['C:\\mock.bin', true], ['\\\\test\\mock.bin', true],
    ['weights/my..weights.bin', false], ['./weights/mock.bin', false],
  ] as const)('checks external location %s at its exact text bytes', (path, flagged) => {
    const entry = field(13, [...field(2, ascii(path)), ...field(1, ascii('location'))]);
    // Tensor-valued attributes use the same scanner as graph initializers.
    const bytes = Uint8Array.from(field(7, field(1, field(5, field(5, entry)))));
    const findings = format.parse(bytes).diagnostics.filter(d => d.code === 'EXTERNAL_DATA_PATH_TRAVERSAL');
    expect(findings).toHaveLength(flagged ? 1 : 0);
    if (flagged) {
      const hit = findings[0];
      expect([...bytes.subarray(hit.start, hit.end! + 1)]).toEqual(ascii(path));
      expect(hit.message).toContain('CVE-2022-25882');
      expect(hit.message).toContain('CVE-2024-27318');
    }
  });

  it('distinguishes truncated wire data, excess raw bytes, and unsafe shape products', () => {
    const codes = (fields: number[]) => format.parse(tensor(fields)).diagnostics
      .map(d => d.code).filter(code => code !== 'INVALID_MODEL');
    expect(codes([8, 1, 16, 1, 74, 10, 0])).toContain('RAW_DATA_TRUNCATED');
    expect(codes([8, 1, 16, 1, ...field(9, Array(8).fill(0))])).toContain('RAW_DATA_OVERFLOW');
    expect(codes([8, ...Array(8).fill(255), 127, 16, 1, ...field(9, [])])).toContain('RAW_DATA_OVERFLOW');
    expect(codes([16, 1, 74, ...Array(8).fill(255), 127])).toContain('RAW_DATA_OVERFLOW');
    // Packed dims, odd count of 4-bit elements, fields in noncanonical order.
    expect(codes([...field(9, [0, 0]), 16, 21, ...field(1, [1, 3])])).toEqual([]);
    expect(codes([8, 0, 16, 1, ...field(9, [])])).toEqual([]);
    expect(codes([74, 128])).toContain('RAW_DATA_TRUNCATED');
    expect(codes([74, ...Array(10).fill(255)])).toContain('RAW_DATA_OVERFLOW');
  });

  it('bounds recursive graph attributes and overflowing tags', () => {
    // Each level is Graph.node -> Node.attribute -> Attribute.g.
    let nested = [18, 1, 71];
    for (let i = 0; i < 18; i++) nested = field(1, field(5, field(6, nested)));
    const bytes = Uint8Array.from(field(7, nested));
    expect(format.parse(bytes).diagnostics.map(d => d.code)).toContain('INSPECTION_LIMIT');
    const malformed = Uint8Array.from([...Array(10).fill(255), 0, 0]);
    expect(format.parse(malformed).diagnostics[0]).toMatchObject({ code: 'INVALID_TAG', start: 0, end: 9 });
  });

  it.each(format.samples)('keeps every inclusive range inside every prefix of $fileName', sample => {
    const full = sample.build();
    for (let n = 0; n <= full.length; n++) {
      const bytes = full.subarray(0, n);
      expect(() => format.detect(bytes)).not.toThrow();
      const parsed = format.parse(bytes);
      expect(parsed.formatId).toBe('onnx');
      for (const range of [...flattenRegions(parsed.regions), ...parsed.diagnostics]) {
        if (!n) {
          expect(range.start).toBeUndefined();
          continue;
        }
        expect(range.start! >= 0 && range.end! >= range.start! && range.end! < n).toBe(true);
      }
      if (!n) expect(parsed.diagnostics.length).toBeGreaterThan(0);
    }
  });
});

describe('ONNX computation graph lens', () => {
  afterEach(cleanup);
  it('connects named values and synchronizes graph and byte selections', () => {
    const bytes = clean.build();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const selection: SelectionState = { regionId: null, activeBytes: [96], hoverByte: null };
    const props = { parsed, bytes, onSelect, selection };
    const view = render(createElement(format.Lens, props));
    expect(view.getByRole('button', { name: 'Initializer bias' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view.getByRole('button', { name: 'To Add · bias' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'onnx-15', activeBytes: [15] });
    view.rerender(createElement(format.Lens, { ...props, selection: { ...selection, ...onSelect.mock.lastCall![0] } }));
    expect(view.getByRole('button', { name: 'Operator Add' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(view.getByRole('button', { name: 'Operator Relu' }), { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'onnx-42', activeBytes: [42] });
  });

  it('jumps from an inspection finding to the offending field', () => {
    const bytes = forensic.build();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const view = render(createElement(format.Lens, {
      parsed, bytes, onSelect, selection: { regionId: null, activeBytes: [], hoverByte: null },
    }));
    fireEvent.click(view.getByRole('button', { name: /raw_data contains 4/ }));
    const start = parsed.diagnostics.find(d => d.code === 'RAW_DATA_TRUNCATED')!.start;
    expect(onSelect).toHaveBeenCalledWith({ regionId: `onnx-${start}`, activeBytes: [start] });
  });
});
