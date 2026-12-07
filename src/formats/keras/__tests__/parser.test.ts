import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LensProps, ParsedFile } from '../../../core/types';
import { flattenRegions, findRegionAtOffset } from '../../../core/rangeIndex';
import { format } from '../index';
import { detectKeras, parseKeras, type KerasData } from '../parser';
import { kerasSamples } from '../sample';

afterEach(cleanup);

const clean = kerasSamples[0].build;
const forensic = kerasSamples[1].build;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const model = (parsed: ParsedFile) => parsed.data as KerasData;

// A recovered local record, deliberately independent of the fixture ZIP writer.
function record(name: string, contents: string) {
  const filename = encoder.encode(name);
  const body = encoder.encode(contents);
  const bytes = new Uint8Array(30 + filename.length + body.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint32(18, body.length, true);
  view.setUint32(22, body.length, true);
  view.setUint16(26, filename.length, true);
  bytes.set(filename, 30);
  bytes.set(body, 30 + filename.length);
  return bytes;
}

describe('Keras detection', () => {
  it('requires local ZIP magic, then the extension or root Keras member names', () => {
    expect(format.extensions).toEqual(['keras']);
    expect(detectKeras(clean(), 'unnamed')).toBe(true);
    for (const weight of ['model.weights.h5', 'model.weights.npz', 'metadata.json']) {
      const recovered = Uint8Array.from([...record(weight, ''), ...record('config.json', '{}')]);
      expect(detectKeras(recovered)).toBe(true);
    }
    const checkpoint = record('archive/data.pkl', 'config.json metadata.json model.weights.h5');
    expect(detectKeras(checkpoint, 'ambiguous.KERAS')).toBe(true);
    for (const name of [undefined, 'archive.zip', 'model.pt']) expect(detectKeras(checkpoint, name)).toBe(false);
    const nested = Uint8Array.from([...record('sub/config.json', '{}'), ...record('metadata.json', '{}')]);
    expect(detectKeras(nested)).toBe(false);
    expect(detectKeras(record('config.json', 'metadata.json'))).toBe(false);
    expect(detectKeras(encoder.encode('%PDF-1.7'), 'wrong.keras')).toBe(false);
    expect(detectKeras(Uint8Array.of(80, 75, 3), 'partial.keras')).toBe(false);
  });
});

it('maps stored members, metadata fields and model connections to inclusive offsets', () => {
  const bytes = clean();
  const parsed = format.parse(bytes);
  expect(parsed.diagnostics).toEqual([]);
  const data = model(parsed);
  expect(data).toMatchObject({
    modelClass: 'Functional', modelName: 'signal_mixer', version: '3.8.0', saved: '2025-01-01@12:00:00',
  });
  expect(data.members.map(m => [m.name, m.payload?.start, m.payload?.end])).toEqual([
    ['metadata.json', 43, 102], ['config.json', 144, 1578], ['model.weights.h5', 1625, 2306],
  ]);
  expect(data.members[0].payload?.fields?.[0]).toEqual({
    key: 'Keras version', value: '3.8.0', offset: 60, length: 7,
  });
  expect(Array.from(bytes.subarray(1625, 1633))).toEqual([137, 72, 68, 70, 13, 10, 26, 10]);
  expect(data.layers.map(l => [l.className, l.start, l.end, l.inputs])).toEqual([
    ['InputLayer', 269, 460, []],
    ['ReLU', 462, 746, ['signal']],
    ['Activation', 748, 1054, ['signal']],
    ['Add', 1056, 1448, ['positive', 'smooth']],
  ]);
  expect(data.layers[0].fields).toContainEqual({ key: 'Shape', value: '? × 4', offset: 378, length: 8 });
  for (const layer of data.layers) {
    expect(JSON.parse(decoder.decode(bytes.subarray(layer.start, layer.end + 1))).config.name).toBe(layer.name);
    expect(findRegionAtOffset(flattenRegions(parsed.regions), layer.start + 1)?.id).toBe(layer.id);
  }
  expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(bytes.length);
});

it('anchors security findings on the offending bytes in a nonzero-offset view', () => {
  const sample = forensic();
  const storage = new Uint8Array(sample.length + 30);
  storage.set(sample, 17);
  const bytes = storage.subarray(17, 17 + sample.length);
  const parsed = format.parse(bytes);
  expect(parsed.diagnostics.map(d => [
    d.code, d.severity, d.start, d.end, decoder.decode(bytes.subarray(d.start!, d.end! + 1)),
  ])).toEqual(expect.arrayContaining([
    ['keras-lambda', 'error', 1488, 1495, '"Lambda"'],
    ['keras-lambda', 'error', 1569, 1580, '"__lambda__"'],
    ['keras-custom-object', 'warning', 1936, 1950, '"Lab>Calibrate"'],
    ['zip-slip', 'error', 3257, 3258, '..'],
  ]));
});

it('uses decoded property names, UTF-8 byte offsets and Sequential order', () => {
  const config = {
    class_name: 'Sequential',
    config: { name: '試験 "Lambda"', layers: [
      { class_name: 'InputLayer', config: { name: '前' } },
      { class_name: 'Dense', config: { name: '後', units: 4, activation: {
        module: 'builtins', class_name: 'function', registered_name: 'function', config: 'Lab>gain',
      } } },
    ] },
  };
  const bytes = record('config.json', JSON.stringify(config).replace('"Dense"', '"D\\u0065nse"'));
  const parsed = parseKeras(bytes);
  const last = model(parsed).layers[1];
  expect(last).toMatchObject({ name: '後', className: 'Dense', inputs: ['前'] });
  expect(JSON.parse(decoder.decode(bytes.subarray(last.start, last.end + 1))).config.units).toBe(4);
  const hook = parsed.diagnostics.find(d => d.code === 'keras-custom-object')!;
  expect(decoder.decode(bytes.subarray(hook.start, hook.end! + 1))).toBe('"Lab>gain"');
  expect(parsed.diagnostics.some(d => d.code === 'keras-lambda')).toBe(false);
});

it('bounds JSON inspection and explains unreadable stored, compressed and encrypted members', () => {
  const deep = '{"config":' + '['.repeat(110) + '0' + ']'.repeat(110) + '}';
  for (const [contents, code] of [[deep, 'json-limit'], ['{"bad":}', 'invalid-json'], ['[]', 'invalid-document']]) {
    const parsed = parseKeras(record('config.json', contents));
    expect(parsed.diagnostics.some(d => d.code === code && d.start! >= 41)).toBe(true);
  }
  for (const [position, value] of [[8, 8], [6, 1], [18, 255]]) {
    const bytes = record('config.json', '{"config":{"layers":[]}}');
    bytes[position] = value;
    const parsed = parseKeras(bytes);
    expect(parsed.diagnostics.some(d => d.code === 'unreadable-json')).toBe(true);
    expect(model(parsed).layers).toEqual([]);
  }
});

it('returns bounded regions and diagnostics for every prefix, including empty input', () => {
  for (const fixture of kerasSamples) {
    const bytes = fixture.build();
    for (let n = 0; n <= bytes.length; n++) {
      const slice = bytes.subarray(0, n);
      detectKeras(slice, fixture.fileName);
      const parsed = parseKeras(slice);
      const spans = [...flattenRegions(parsed.regions), ...parsed.diagnostics];
      const invalid = spans.find(({ start, end }) =>
        (start !== undefined || end !== undefined) && !(start! >= 0 && start! <= end! && end! < n));
      if (invalid) throw new Error(`Invalid offsets for ${fixture.id} at ${n}: ${JSON.stringify(invalid)}`);
      if (n < bytes.length && parsed.diagnostics.length === 0) throw new Error(`Unreported truncation at ${n}`);
    }
  }
});

it('selects layer bytes from the SVG and follows external hex and archive selections', () => {
  const bytes = clean();
  const parsed = parseKeras(bytes);
  const onSelect = vi.fn();
  const props: LensProps = { bytes, parsed, onSelect, selection: { regionId: null, activeBytes: [], hoverByte: null } };
  const lens = render(createElement(format.Lens, props));
  const merge = lens.getByRole('button', { name: 'blend, Add' });
  fireEvent.keyDown(merge, { key: 'Enter' });
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'layer-1056', activeBytes: [1056] });
  lens.rerender(createElement(format.Lens, {
    ...props, selection: { ...props.selection, regionId: 'payload-144', activeBytes: [1150] },
  }));
  expect(merge.getAttribute('aria-pressed')).toBe('true');
  expect(lens.getByText('Receives from positive, smooth')).toBeTruthy();
  fireEvent.click(lens.getByRole('button', { name: /model\.weights\.h5/ }));
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'payload-1625', activeBytes: [1625] });
});
