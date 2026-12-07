import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { decodeBlock, detectGguf, readFloat16, parseGguf, type GgufData } from '../parser';
import { ggufSamples } from '../sample';

const clean = ggufSamples[0].build;
const forensic = ggufSamples[1].build;
afterEach(cleanup);

describe('GGUF LLM Weights', () => {
  it('recognizes only the four literal signature bytes, independent of the filename', () => {
    expect(format.extensions).toEqual(['gguf']);
    expect(detectGguf(clean(), 'blob.bin')).toBe(true);
    expect(detectGguf(clean().subarray(0, 4))).toBe(true);
    for (const bytes of [
      new Uint8Array(), clean().subarray(0, 3), new Uint8Array([0, 97, 115, 109]),
      new Uint8Array([0x89, 0x50, 0x4e, 0x47]), new TextEncoder().encode('FUGG'),
      ...['%PDF', 'SQLite format 3', 'PK\x03\x04', '\x7fELF'].map(s => new TextEncoder().encode(s)),
    ]) expect(detectGguf(bytes, 'renamed.gguf')).toBe(false);
  });

  it('decodes the v3 header, typed metadata, UTF-8 vocabulary, and all three tensor descriptors', () => {
    const bytes = clean();
    const parsed = format.parse(bytes);
    const data = parsed.data as GgufData;
    expect(parsed.diagnostics).toEqual([]);
    expect(bytes.length).toBe(928);
    expect(data).toMatchObject({ version: 3, littleEndian: true, alignment: 32, dataStart: 512 });
    expect(parsed.regions[0].fields).toEqual([
      { key: 'Magic', value: 'GGUF', offset: 0, length: 4 },
      { key: 'Version', value: '3', offset: 4, length: 4 },
      { key: 'Tensor count', value: '3', offset: 8, length: 8 },
      { key: 'Metadata count', value: '6', offset: 16, length: 8 },
    ]);
    expect(data.metadata.map(m => [m.key, m.type, m.value])).toEqual([
      ['general.architecture', 'STRING', 'llama'],
      ['llama.context_length', 'UINT32', '2048'],
      ['general.quantization_version', 'UINT32', '2'],
      ['general.alignment', 'UINT32', '32'],
      ['tokenizer.ggml.model', 'STRING', 'llama'],
      ['tokenizer.ggml.tokens', 'ARRAY', 'STRING[4] · <unk>, <s>, </s>, ▁byte'],
    ]);
    expect(parsed.regions.find(r => r.id === 'kv-1')?.fields?.at(-1)).toEqual({
      key: 'Value', value: '2048', offset: 101, length: 4,
    });
    expect(data.tensors.map(t => [t.name, t.type, t.dimensions, t.offset, t.size])).toEqual([
      ['blk.0.attn_q.weight', 'Q4_K', [256n, 2n], 0n, 288n],
      ['blk.0.attn_k.weight', 'Q8_0', [32n, 1n], 288n, 34n],
      ['output_norm.weight', 'F16', [32n], 352n, 64n],
    ]);
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['header', 0, 23], ['kv-0', 24, 68], ['kv-1', 69, 104], ['kv-2', 105, 148],
      ['kv-3', 149, 181], ['kv-4', 182, 226], ['kv-5', 227, 322], ['tensor-0', 323, 381],
      ['tensor-1', 382, 440], ['tensor-2', 441, 490], ['pad-491', 491, 511],
      ['tensor-0-data', 512, 799], ['tensor-1-data', 800, 833], ['pad-834', 834, 863],
      ['tensor-2-data', 864, 927],
    ]);
    expect(parsed.bloat.reduce((sum, s) => sum + s.bytes, 0)).toBe(928);
  });

  it('locates each SSTI indicator beyond the UTF-8 preview and the overflowing tensor axis', () => {
    const bytes = forensic();
    const parsed = parseGguf(bytes);
    expect((parsed.data as GgufData).version).toBe(2);
    expect((parsed.data as GgufData).metadata.at(-1)?.value).not.toContain('__subclasses__');
    const markers = parsed.diagnostics.filter(d => d.code === 'CHAT_TEMPLATE_SSTI');
    expect(markers.map(d => new TextDecoder().decode(bytes.subarray(d.start, d.end! + 1)))).toEqual([
      '__subclasses__', '__globals__', '__builtins__', 'popen', 'os.system',
    ]);
    expect(markers.every(d => d.severity === 'warning' && d.message.includes('CVE-2024-34359'))).toBe(true);
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['CHAT_TEMPLATE_SSTI', 553, 566], ['CHAT_TEMPLATE_SSTI', 568, 578],
      ['CHAT_TEMPLATE_SSTI', 580, 591], ['CHAT_TEMPLATE_SSTI', 593, 597],
      ['CHAT_TEMPLATE_SSTI', 599, 607], ['DIMENSION_OVERFLOW', 820, 827],
      ['UNREFERENCED_GAP', 1152, 1407], ['NONZERO_PADDING', 1442, 1442],
      ['TENSOR_OUT_OF_BOUNDS', 832, 839], ['TRAILING_DATA', 1536, 1631],
    ]);
    expect(parsed.bloat).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: 'Unreferenced gap', bytes: 256 }),
      expect.objectContaining({ label: 'Alignment padding', bytes: 54 }),
      expect.objectContaining({ label: 'Trailing data', bytes: 96 }),
    ]));
  });

  it('anchors array framing and each tensor axis to their encoded bytes', () => {
    const { regions } = parseGguf(clean());
    expect(regions.find(r => r.id === 'kv-5')?.fields).toEqual(expect.arrayContaining([
      { key: 'Key length', value: '21', offset: 227, length: 8 },
      { key: 'Element type', value: 'STRING', offset: 260, length: 4 },
      { key: 'Array length', value: '4', offset: 264, length: 8 },
    ]));
    expect(regions.find(r => r.id === 'tensor-0')?.fields).toEqual(expect.arrayContaining([
      { key: 'Dimension 0', value: '256', offset: 354, length: 8 },
      { key: 'Dimension 1', value: '2', offset: 362, length: 8 },
    ]));
  });

  it('scans only string chat templates and ignores longer identifiers and payload bytes', () => {
    const bytes = forensic();
    bytes[552] = 95; // Adjacent identifier character before __subclasses__.
    bytes[598] = 95; // Joins popen and os.system into one identifier sequence.
    const hits = () => parseGguf(bytes).diagnostics.filter(d => d.code === 'CHAT_TEMPLATE_SSTI');
    expect(hits().map(d => d.start)).toEqual([568, 580]);
    bytes[331] = 88; // Rename tokenizer.chat_template.
    bytes.set(new TextEncoder().encode('__globals__'), 900);
    expect(hits()).toEqual([]);
  });

  it('accepts an ordinary chat template and reports a mistyped template at its type tag', () => {
    const bytes = forensic();
    const view = new DataView(bytes.buffer);
    const typeAt = 354;
    const bodyAt = typeAt + 12;
    const end = bodyAt + Number(view.getBigUint64(typeAt + 4, true));
    bytes.fill(32, bodyAt, end);
    bytes.set(new TextEncoder().encode('{{ bos_token }} {{ message.content }}'), bodyAt);
    expect(parseGguf(bytes).diagnostics.some(d => d.code.startsWith('CHAT_TEMPLATE'))).toBe(false);
    view.setUint32(typeAt, 4, true);
    view.setBigUint64(8, 0n, true);
    const parsed = parseGguf(bytes.subarray(0, typeAt + 8));
    expect(parsed.diagnostics).toEqual([expect.objectContaining({
      code: 'CHAT_TEMPLATE_TYPE', start: typeAt, end: typeAt + 3,
    })]);
  });

  it.each([
    [0, [255], '255'], [1, [255], '-1'], [2, [0, 1], '256'], [3, [255, 255], '-1'],
    [4, [0, 0, 1, 0], '65536'], [5, [0, 0, 0, 128], '-2147483648'],
    [6, [0, 0, 192, 63], '1.5'], [7, [1], 'true'], [12, [0, 0, 0, 0, 0, 0, 248, 191], '-1.5'],
  ] as const)('decodes scalar type %i at the tagged width', (type, payload, value) => {
    const bytes = new Uint8Array(37 + payload.length);
    const view = new DataView(bytes.buffer);
    bytes.set([71, 71, 85, 70, 3]);
    view.setBigUint64(16, 1n, true);
    view.setBigUint64(24, 1n, true);
    bytes[32] = 120;
    view.setUint32(33, type, true);
    bytes.set(payload, 37);
    const parsed = parseGguf(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[1].fields?.at(-1)).toEqual({ key: 'Value', value, offset: 37, length: payload.length });
  });

  it('checks uint64 element and encoded-byte limits independently of file bounds', () => {
    const bytes = clean();
    const view = new DataView(bytes.buffer);
    view.setBigUint64(471, 1n << 63n, true); // F16, rank one.
    const parsed = parseGguf(bytes);
    expect(parsed.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'STORAGE_SIZE_OVERFLOW', start: 479, end: 482 }),
      expect.objectContaining({ code: 'TRUNCATED_TENSOR', start: 483, end: 490 }),
    ]));
    expect(parsed.diagnostics.some(d => d.code === 'DIMENSION_OVERFLOW')).toBe(false);
    expect((parsed.data as GgufData).tensors.at(-1)?.size).toBe(1n << 64n);
    view.setBigUint64(471, (1n << 63n) - 1n, true);
    expect(parseGguf(bytes).diagnostics.map(d => d.code)).toEqual(['TRUNCATED_TENSOR']);
  });

  it('checks multiplication even when the encoding is unknown and offsets exceed JS integer precision', () => {
    const bytes = forensic();
    const view = new DataView(bytes.buffer);
    view.setUint32(828, 999, true);
    view.setBigUint64(832, (1n << 64n) - 32n, true);
    const parsed = parseGguf(bytes);
    expect(parsed.diagnostics.map(d => d.code)).toEqual(expect.arrayContaining([
      'DIMENSION_OVERFLOW', 'UNKNOWN_ENCODING', 'TENSOR_OUT_OF_BOUNDS',
    ]));
    expect((parsed.data as GgufData).tensors.at(-1)?.payloadId).toBeUndefined();
    expect(parsed.bloat.reduce((total, s) => total + s.bytes, 0)).toEqual(bytes.length);
  });

  it('reads actual Q4_K scale/minimum bits, Q8_0 signed weights and endian-aware binary16', () => {
    const bytes = clean();
    const q4 = new DataView(bytes.buffer, 512, 144);
    const weights = decodeBlock('Q4_K', q4, true);
    expect(readFloat16(q4, 0, true)).toBe(0.015625);
    expect(weights).toHaveLength(256);
    expect(weights[1]).toEqual({ index: 1, lane: 17, value: 0.0078125 });
    expect(weights[33]).toEqual({ index: 33, lane: 17, value: -0.0078125 });
    // The byte at lane 80 holds two weights with different six-bit scale/min pairs.
    expect(weights[128]).toEqual({ index: 128, lane: 80, value: -0.15625 });
    expect(weights[160]).toEqual({ index: 160, lane: 80, value: 0.90625 });
    expect(decodeBlock('Q8_0', new DataView(bytes.buffer, 800, 34), true)[0]).toEqual({
      index: 0, lane: 2, value: -0.5,
    });
    const bigEndian = new DataView(Uint8Array.of(0xc0, 0, 0, 1).buffer);
    expect(decodeBlock('F16', bigEndian, false).map(w => w.value)).toEqual([-2, 2 ** -24]);
    expect(decodeBlock('F16', new DataView(bytes.buffer, 864, 1), true)).toEqual([]);
  });

  it.each(ggufSamples)('preserves region and diagnostic bounds for every prefix of $fileName', sample => {
    const bytes = sample.build();
    for (let length = 0; length <= bytes.length; length++) {
      const parsed = parseGguf(bytes.subarray(0, length));
      for (const range of [...parsed.regions, ...parsed.diagnostics]) {
        if (!length && range.start === undefined && range.end === undefined) continue;
        if (range.start === undefined || range.end === undefined ||
            range.start < 0 || range.end < range.start || range.end >= length) {
          throw new Error(`Invalid range at prefix ${length}`);
        }
      }
      expect(parsed.bloat.reduce((sum, s) => sum + s.bytes, 0)).toBe(length);
      if (sample === ggufSamples[0] && length < bytes.length) {
        expect(parsed.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });

  it('reads big-endian v3 fields from a nonzero byteOffset and honors explicit alignment', () => {
    const buffer = new Uint8Array(3 + 130);
    const bytes = buffer.subarray(3);
    const view = new DataView(buffer.buffer, 3);
    bytes.set([71, 71, 85, 70]);
    view.setUint32(4, 3);
    view.setBigUint64(8, 1n);
    view.setBigUint64(16, 1n);
    view.setBigUint64(24, 17n);
    bytes.set(new TextEncoder().encode('general.alignment'), 32);
    view.setUint32(49, 4);
    view.setUint32(53, 128);
    view.setBigUint64(57, 1n);
    bytes[65] = 119;
    view.setUint32(66, 1);
    view.setBigUint64(70, 1n);
    view.setUint32(78, 1);
    const parsed = parseGguf(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data).toMatchObject({ littleEndian: false, alignment: 128, dataStart: 128 });
    expect(parsed.regions.at(-1)).toMatchObject({ start: 128, end: 129, name: 'w storage' });
  });

  it.each([
    [0, 0, 'INVALID_MAGIC'], [4, 1, 'UNSUPPORTED_VERSION'], [20, 0xffffffff, 'OVERSIZED_COUNT'],
    [52, 77, 'UNKNOWN_KV_TYPE'], [178, 0, 'INVALID_ALIGNMENT'], [350, 5, 'INVALID_RANK'],
    [354, 255, 'INVALID_SHAPE'], [370, 200, 'UNKNOWN_ENCODING'], [374, 1, 'MISALIGNED_TENSOR'],
    [433, 256, 'OVERLAPPING_TENSORS'], [487, 0xffffffff, 'TENSOR_OUT_OF_BOUNDS'],
  ] as const)('reports corrupted field at byte %i (%s)', (offset, value, code) => {
    const bytes = clean();
    new DataView(bytes.buffer).setUint32(offset, value, true);
    const parsed = parseGguf(bytes);
    expect(parsed.diagnostics.some(d => d.code === code)).toBe(true);
    expect(parsed.bloat.reduce((n, s) => n + s.bytes, 0)).toBe(bytes.length);
  });

  it('retains full 64-bit metadata precision and consumes nested arrays before subsequent entries', () => {
    const bytes = new Uint8Array(120);
    const view = new DataView(bytes.buffer);
    bytes.set([71, 71, 85, 70, 2]);
    view.setBigUint64(16, 2n, true);
    view.setBigUint64(24, 1n, true);
    bytes[32] = 97;
    view.setUint32(33, 9, true);
    view.setUint32(37, 9, true);
    view.setBigUint64(41, 1n, true);
    view.setUint32(49, 11, true);
    view.setBigUint64(53, 2n, true);
    view.setBigInt64(61, -1n, true);
    view.setBigInt64(69, -(2n ** 63n), true);
    view.setBigUint64(77, 1n, true);
    bytes[85] = 98;
    view.setUint32(86, 10, true);
    view.setBigUint64(90, 2n ** 64n - 1n, true);
    const parsed = parseGguf(bytes.subarray(0, 98));
    expect(parsed.diagnostics).toEqual([]);
    expect((parsed.data as GgufData).metadata.map(m => m.value)).toEqual([
      'ARRAY[1] · INT64[2] · -1, -9223372036854775808', '18446744073709551615',
    ]);
  });

  it('skips the unshown vocabulary entries and locates the following tensor at the default alignment', () => {
    const bytes = clean();
    // Rename the alignment key, leaving the standardized key absent.
    bytes[157] = 'x'.charCodeAt(0);
    // Insert an extra length-prefixed token after the four-token preview.
    const extended = new Uint8Array(960);
    extended.set(bytes.subarray(0, 323));
    const view = new DataView(extended.buffer);
    view.setBigUint64(264, 5n, true);
    view.setBigUint64(323, 16n, true);
    extended.set(new TextEncoder().encode('additional token'), 331);
    extended.set(bytes.subarray(323, 491), 347);
    extended.set(bytes.subarray(512), 544);
    const parsed = parseGguf(extended);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data).toMatchObject({ alignment: 32, dataStart: 544 });
    expect((parsed.data as GgufData).metadata.at(-1)?.value).toBe('STRING[5] · <unk>, <s>, </s>, ▁byte, …');
    expect(parsed.regions.find(r => r.id === 'tensor-0')).toMatchObject({ start: 347, end: 405 });
  });

  it('identifies a malformed boolean outside the displayed array preview', () => {
    const bytes = clean();
    const view = new DataView(bytes.buffer);
    view.setUint32(260, 7, true);
    view.setBigUint64(264, 5n, true);
    bytes.set([0, 1, 0, 1, 2], 272);
    expect(parseGguf(bytes).diagnostics).toEqual([
      expect.objectContaining({ code: 'INVALID_BOOL', start: 276, end: 276 }),
    ]);
  });

  it('links a template indicator to its exact metadata bytes in both directions', () => {
    const bytes = forensic();
    const onSelect = vi.fn();
    const props = { bytes, parsed: parseGguf(bytes), onSelect };
    const { getByRole, rerender } = render(createElement(format.Lens, {
      ...props, selection: { regionId: 'header', activeBytes: [], hoverByte: null },
    }));
    const finding = getByRole('button', { name: /Literal __globals__/ });
    fireEvent.click(finding);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'kv-6', activeBytes: [568] });
    rerender(createElement(format.Lens, {
      ...props, selection: { regionId: 'kv-6', activeBytes: [571], hoverByte: null },
    }));
    expect(finding.getAttribute('aria-pressed')).toBe('true');
  });

  it('plots both nibbles of the final available byte in a truncated Q4_K block', () => {
    const bytes = clean().subarray(0, 529);
    const onSelect = vi.fn();
    const { getByRole, getByText } = render(createElement(format.Lens, {
      bytes, parsed: parseGguf(bytes), selection: { regionId: null, activeBytes: [528], hoverByte: null }, onSelect,
    }));
    expect(getByText(/2 decoded weights/)).toBeTruthy();
    fireEvent.click(getByText('w[32] = -0.0078125 · 0x0210'));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tensor-0-data', activeBytes: [528] });
    fireEvent.keyDown(getByRole('group', { name: /decoded weights/ }), { key: 'ArrowLeft' });
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tensor-0-data', activeBytes: [527] });
  });

  it('synchronizes the lens with a selected weight byte and sends exact offsets back to the workbench', () => {
    const bytes = clean();
    const parsed = parseGguf(bytes);
    const onSelect = vi.fn();
    const { getByRole, getByText } = render(createElement(format.Lens, {
      bytes, parsed, selection: { regionId: null, activeBytes: [673], hoverByte: null }, onSelect,
    }));
    expect(getByText('Q4_K block 2')).toBeTruthy();
    const weights = getByRole('button', { name: /4-bit weights/ });
    expect(weights.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(weights);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tensor-0-data', activeBytes: [672] });
    fireEvent.click(getByRole('button', { name: 'llama.context_length' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'kv-1', activeBytes: [69] });
    fireEvent.keyDown(getByRole('slider'), { key: 'ArrowRight' });
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tensor-1-data', activeBytes: [800] });
  });
});
