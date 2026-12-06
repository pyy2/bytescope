import { createElement } from 'react';
import { fireEvent, render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detectGlb, parseGlb } from '../parser';
import { glbSamples } from '../sample';

const clean = glbSamples[0].build();
const bloated = glbSamples[1].build();

function container(scene: unknown, bin?: number[]): Uint8Array {
  const json = new TextEncoder().encode(JSON.stringify(scene));
  const binHeader = 20 + Math.ceil(json.length / 4) * 4;
  const bytes = new Uint8Array(binHeader + (bin ? 8 + bin.length : 0));
  const view = new DataView(bytes.buffer);
  bytes.set(clean.subarray(0, 20));
  view.setUint32(8, bytes.length, true);
  view.setUint32(12, binHeader - 20, true);
  bytes.fill(0x20, 20, binHeader);
  bytes.set(json, 20);
  if (bin) {
    view.setUint32(binHeader, bin.length, true);
    view.setUint32(binHeader + 4, 0x004e4942, true);
    bytes.set(bin, binHeader + 8);
  }
  return bytes;
}

describe('glTF 2.0 Binary', () => {
  it('requires the complete case-sensitive signature regardless of filename', () => {
    expect(detectGlb(clean, 'scene.bin')).toBe(true);
    expect(detectGlb(clean.subarray(0, 3), 'scene.glb')).toBe(false);
    expect(detectGlb(new TextEncoder().encode('gltf'), 'scene.glb')).toBe(false);
    expect(detectGlb(new Uint8Array([0, 97, 115, 109]), 'fake.glb')).toBe(false);
  });

  it('decodes the indexed triangle from a nonzero array offset', () => {
    const backing = new Uint8Array(clean.length + 6);
    backing.set(clean, 3);
    const file = parseGlb(backing.subarray(3, 3 + clean.length));
    expect(file.diagnostics).toEqual([]);
    expect(file.regions.map(r => [r.start, r.end])).toEqual([
      [0, 11], [12, 19], [20, 507], [508, 515], [516, 551], [552, 557], [558, 559],
    ]);
    expect(file.regions[0].fields).toEqual([
      { key: 'Magic', value: 'glTF', offset: 0, length: 4 },
      { key: 'Version', value: '2', offset: 4, length: 4 },
      { key: 'File length', value: '560', offset: 8, length: 4 },
    ]);
    expect(file.regions[3].fields?.map(f => f.value)).toEqual(['44', 'BIN']);
    expect(file.data).toMatchObject({ scene: { scenes: 1, meshes: 1, nodes: 1, images: 0 } });
    expect(file.bloat.map(b => [b.label, b.bytes])).toEqual([
      ['Container headers', 28], ['Scene JSON', 488], ['Mesh geometry', 42], ['Alignment padding', 2],
    ]);
  });

  it('links the BIN allocation diagram to selection in both directions', () => {
    const parsed = format.parse(clean);
    const select = vi.fn();
    const props = {
      bytes: clean, parsed, onSelect: select,
      selection: { regionId: null, activeBytes: [553], hoverByte: null },
    };
    const lens = render(createElement(format.Lens, props));
    const bin = within(lens.getByRole('group', { name: 'BIN allocation' }));
    const positions = bin.getByRole('button', { name: 'Mesh geometry · bufferView[0]' });
    const indices = bin.getByRole('button', { name: 'Mesh geometry · bufferView[1]' });
    expect(indices.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(positions);
    const next = select.mock.calls[0][0];
    expect(next).toEqual({ regionId: 'glb-516', activeBytes: [516] });
    lens.rerender(createElement(format.Lens, { ...props, selection: { ...props.selection, ...next } }));
    expect(positions.getAttribute('aria-pressed')).toBe('true');
    expect(indices.getAttribute('aria-pressed')).toBe('false');
    lens.unmount();
  });

  it('distinguishes stale export bytes from legal padding', () => {
    const result = parseGlb(bloated);
    expect(result.diagnostics).toEqual([expect.objectContaining({ code: 'EXCESS_BIN', start: 560, end: 1583 })]);
    expect(result.bloat.find(b => b.label === 'Excess bytes')?.bytes).toBe(1024);
  });

  it('accounts for every physical byte once on every prefix of both fixtures', () => {
    for (const bytes of [clean, bloated]) {
      for (let n = 0; n <= bytes.length; n++) {
        const file = parseGlb(bytes.subarray(0, n));
        let next = 0;
        for (const r of file.regions) {
          if (r.start !== next || r.end < r.start || r.end >= n) throw new Error(`Bad region at length ${n}`);
          next = r.end + 1;
        }
        expect(next).toBe(n);
        expect(file.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(n);
        if (n < bytes.length) expect(file.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });

  it('allows JSON-only scenes and external buffers', () => {
    const scene = { asset: { version: '2.0' }, buffers: [{ uri: 'mesh.bin', byteLength: 128 }] };
    expect(parseGlb(container(scene)).diagnostics).toEqual([]);
    expect(parseGlb(container({ ...scene, buffers: [{ byteLength: 128 }] })).diagnostics)
      .toContainEqual(expect.objectContaining({ code: 'MISSING_BIN' }));
  });

  it('attributes image bytes and gaps while excluding external and aliased views from totals', () => {
    const bytes = container({
      asset: { version: '2.0' },
      buffers: [{ byteLength: 8 }, { uri: 'other.bin', byteLength: 10 }],
      images: [{ bufferView: 0, mimeType: 'image/png' }],
      bufferViews: [
        { buffer: 0, byteOffset: 2, byteLength: 4 },
        { buffer: 1, byteLength: 10 },
        { buffer: 0, byteOffset: 2, byteLength: 4 },
      ],
    }, Array(8).fill(0));
    const result = parseGlb(bytes);
    expect(result.bloat.find(b => b.label === 'Embedded images')?.bytes).toBe(4);
    expect(result.bloat.find(b => b.label === 'Outside buffer views')?.bytes).toBe(4);
    expect(result.bloat.reduce((n, b) => n + b.bytes, 0)).toBe(bytes.length);
  });

  it('reports malformed JSON, invalid UTF-8, bad padding and oversized chunk declarations', () => {
    for (const [offset, value, code] of [
      [20, 0x21, 'INVALID_JSON'], [21, 0xff, 'INVALID_JSON'], [559, 1, 'NONZERO_PADDING'],
      [4, 1, 'BAD_VERSION'], [0, 0, 'BAD_MAGIC'], [511, 0xff, 'SHORT_CHUNK'],
    ] as const) {
      const copy = clean.slice();
      copy[offset] = value;
      expect(parseGlb(copy).diagnostics.map(d => d.code)).toContain(code);
    }
  });
});
