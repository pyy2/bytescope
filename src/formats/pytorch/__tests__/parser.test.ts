import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detectPytorch, parsePytorch, type CheckpointData } from '../parser';
import { pytorchSamples } from '../sample';

const ascii = (s: string) => new TextEncoder().encode(s);
const [healthy, forensic] = pytorchSamples;

function localMember(name: string, payload: ArrayLike<number>, method = 0) {
  const path = ascii(name);
  const bytes = new Uint8Array(30 + path.length + payload.length);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(8, method, true);
  view.setUint32(18, payload.length, true);
  view.setUint32(22, payload.length, true);
  view.setUint16(26, path.length, true);
  bytes.set(path, 30);
  bytes.set(payload, 30 + path.length);
  return bytes;
}

afterEach(cleanup);

describe('PyTorch checkpoint detection', () => {
  it('requires a local ZIP signature, including with a checkpoint extension', () => {
    for (const ext of ['pt', 'PTH', 'ckpt']) {
      expect(detectPytorch(localMember('unmarked', []), 'weights.' + ext)).toBe(true);
      expect(detectPytorch(ascii('%PDF-1.7'), 'weights.' + ext)).toBe(false);
    }
    expect(detectPytorch(new Uint8Array())).toBe(false);
    expect(detectPytorch(healthy.build())).toBe(true);
  });

  it('reads member names, including later records, and ignores marker strings in payloads', () => {
    const generic = localMember('readme.txt', ascii('archive/data.pkl and archive/byteorder'));
    expect(detectPytorch(generic, 'notes.zip')).toBe(false);
    expect(detectPytorch(localMember('archive/data.pkl.txt', []))).toBe(false);
    expect(detectPytorch(localMember('archive/nested/data.pkl', []))).toBe(false);
    for (const marker of ['data.pkl', 'model/data.pkl', 'byteorder', 'model/byteorder']) {
      const bytes = Uint8Array.from([...generic, ...localMember(marker, [])]);
      expect(detectPytorch(bytes, 'unlabelled.bin')).toBe(true);
    }
  });
});

describe('Checkpoint layout and pickle analysis', () => {
  it('maps a streamed ZIP64 state dictionary, metadata and aligned raw tensor to outer offsets', () => {
    // A nonzero backing-buffer offset must not shift any reported file coordinates.
    const full = healthy.build();
    const buffer = new Uint8Array(13 + full.length);
    buffer.set(full, 13);
    const bytes = buffer.subarray(13);
    const parsed = parsePytorch(bytes);
    const { entries, version, byteorder } = parsed.data as CheckpointData;
    expect(parsed.diagnostics).toEqual([]);
    expect([version, byteorder]).toEqual(['3', 'little']);
    expect(entries.map(e => [e.name, e.kind, e.payload?.start, e.payload?.end])).toEqual([
      ['archive/data.pkl', 'Pickle', 64, 206],
      ['archive/byteorder', 'Metadata', 320, 325],
      ['archive/data/0', 'Storage', 448, 463],
      ['archive/version', 'Metadata', 576, 577],
    ]);
    expect(entries[0].header).toMatchObject({ start: 0, end: 63 });
    expect(entries[0].descriptor).toMatchObject({ start: 207, end: 222 });
    expect(entries[0].directory).toMatchObject({ start: 594, end: 655 });
    expect(entries[1].payload?.fields).toContainEqual({ key: 'byteorder', value: 'little', offset: 320, length: 6 });
    const view = new DataView(bytes.buffer, bytes.byteOffset);
    expect([448, 452, 456, 460].map(at => view.getFloat32(at, true))).toEqual([1, 0, 0, 1]);
    const ops = entries[0].ops;
    expect(ops[0]).toEqual({ name: 'PROTO', operand: '2', start: 64, end: 65 });
    expect(ops[3]).toEqual({ name: 'GLOBAL', operand: 'torch._utils._rebuild_tensor_v2', start: 78, end: 110 });
    expect(ops.at(-3)).toEqual({ name: 'REDUCE', operand: 'torch._utils._rebuild_tensor_v2', start: 204, end: 204 });
    expect(ops.at(-1)).toMatchObject({ name: 'STOP', start: 206, end: 206 });
    expect(ops.slice(1).every((op, i) => op.start === ops[i].end + 1)).toBe(true);
    expect(parsed.bloat.reduce((n, r) => n + r.bytes, 0)).toBe(bytes.length);
  });

  it('pins a stack-resolved risky reference, its call, and the traversal name to distinct spans', () => {
    const parsed = parsePytorch(forensic.build());
    const { entries } = parsed.data as CheckpointData;
    expect(entries[0].ops.find(op => op.name === 'STACK_GLOBAL')?.operand).toBe('builtins.eval');
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual(expect.arrayContaining([
      ['ZIP_SLIP', 496, 515],
      ['UNEXPECTED_ENTRY', 496, 515],
      ['PICKLE_RISKY_GLOBAL', 82, 82],
      ['PICKLE_RCE_REDUCE', 84, 84],
    ]));
  });

  it('tracks direct globals through memo reads and distinguishes the callable actually reduced', () => {
    // Only symbolic references and empty argument tuples occur in this inspection fixture.
    const stream = ascii('cos\ngetcwd\nq\x010ccollections\nOrderedDict\n)R0h\x01)R.');
    const parsed = parsePytorch(localMember('data.pkl', stream));
    const { entries } = parsed.data as CheckpointData;
    const calls = entries[0].ops.filter(op => op.name === 'REDUCE');
    expect(calls.map(op => [op.operand, op.risk])).toEqual([
      ['collections.OrderedDict', undefined], ['os.getcwd', 'Potential RCE'],
    ]);
    expect(parsed.diagnostics.filter(d => d.code === 'PICKLE_RCE_REDUCE')).toHaveLength(1);
  });

  it('preserves instruction boundaries for frames and opaque binary arguments', () => {
    const raw = ascii('cos\ngetcwd\nR.');
    const body = [0x43, raw.length, ...raw, 0x2e];
    const stream = [0x80, 4, 0x95, body.length, 0, 0, 0, 0, 0, 0, 0, ...body];
    const parsed = parsePytorch(localMember('data.pkl', stream));
    const { entries } = parsed.data as CheckpointData;
    expect(entries[0].ops.map(op => op.name)).toEqual(['PROTO', 'FRAME', 'SHORT_BINBYTES', 'STOP']);
    expect(parsed.diagnostics.map(d => d.code)).toEqual(['MISSING_DIRECTORY']);
  });

  it('reads ZIP64 member sizes from their extra field and keeps the pickle inside the member', () => {
    const record = localMember('data.pkl', []);
    const extra = new Uint8Array(20);
    const view = new DataView(extra.buffer);
    view.setUint16(0, 1, true);
    view.setUint16(2, 16, true);
    view.setBigUint64(4, 4n, true);
    view.setBigUint64(12, 4n, true);
    record.fill(255, 18, 26);
    record[28] = extra.length;
    const bytes = Uint8Array.from([...record, ...extra, 0x8a, 1, 255, 0x2e, ...localMember('version', ascii('3'))]);
    const parsed = parsePytorch(bytes);
    const { entries } = parsed.data as CheckpointData;
    expect(entries).toHaveLength(2);
    expect(entries[0].header.fields).toContainEqual({ key: 'Packed size', value: '4', offset: 50, length: 8 });
    expect(entries[0].ops[0]).toEqual({ name: 'LONG1', operand: '-1', start: 58, end: 60 });
    expect(entries[1].value).toBe('3');
  });

  it('keeps streamed pickle findings visible in an archive with an appended suffix', () => {
    const bytes = forensic.build();
    const parsed = parsePytorch(Uint8Array.from([...bytes, 1, 2, 3]));
    expect(parsed.diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'ARCHIVE_TRAILER', start: bytes.length, end: bytes.length + 2 }),
      expect.objectContaining({ code: 'PICKLE_RCE_REDUCE', start: 84 }),
    ]));
  });

  it('diagnoses opaque data, truncated arguments, unknown opcodes and directory name conflicts', () => {
    const opaque = parsePytorch(localMember('data.pkl', [0x52], 8));
    expect((opaque.data as CheckpointData).entries[0].ops).toEqual([]);
    expect(opaque.diagnostics.some(d => d.code === 'OPAQUE_MEMBER')).toBe(true);
    for (const [payload, code] of [
      [[0x8d, 255, 255, 255, 255, 255, 255, 255, 255], 'TRUNCATED_OPCODE'],
      [[0x63, 0x61, 0x0a, 0x62], 'TRUNCATED_OPCODE'],
      [[0xff], 'UNKNOWN_OPCODE'],
      [[0x80, 2], 'MISSING_STOP'],
    ] as const) {
      const parsed = parsePytorch(localMember('data.pkl', payload));
      expect(parsed.diagnostics).toContainEqual(expect.objectContaining({ code, start: code === 'MISSING_STOP' ? 39 : 38 }));
    }
    const mismatch = healthy.build();
    mismatch.set(ascii('../'), 594 + 46);
    const parsed = parsePytorch(mismatch);
    expect(parsed.diagnostics.map(d => d.code)).toEqual(expect.arrayContaining(['ZIP_SLIP', 'HEADER_MISMATCH']));
    expect((parsed.data as CheckpointData).entries[0].ops).toEqual([]);
  });

  it('returns bounded regions and findings for every prefix, including the empty buffer', () => {
    for (const fixture of pytorchSamples) {
      const bytes = fixture.build();
      for (let n = 0; n <= bytes.length; n++) {
        const slice = bytes.subarray(0, n);
        detectPytorch(slice);
        const parsed = parsePytorch(slice);
        const spans = [...parsed.regions, ...parsed.diagnostics];
        expect(spans.every(({ start, end }) => start === undefined
          ? n === 0 && end === undefined
          : end !== undefined && 0 <= start && start <= end && end < n)).toBe(true);
        if (n < bytes.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      }
    }
  });
});

describe('Checkpoint lens', () => {
  it('opens the opcode page for an external byte selection and selects full operands in the hex view', () => {
    const bytes = healthy.build();
    const parsed = parsePytorch(bytes);
    const onSelect = vi.fn();
    const { entries } = parsed.data as CheckpointData;
    const regionId = entries[0].payload!.id;
    const props = { bytes, parsed, onSelect, selection: { regionId, activeBytes: [199], hoverByte: null } };
    const lens = render(createElement(format.Lens, props));
    const button = lens.getByRole('button', { name: /GLOBAL collections.OrderedDict/ });
    expect(button.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(button);
    expect(onSelect).toHaveBeenLastCalledWith({
      regionId, activeBytes: Array.from({ length: 25 }, (_, i) => i + 176),
    });
    lens.rerender(createElement(format.Lens, {
      ...props, selection: { regionId: entries[2].payload!.id, activeBytes: [450], hoverByte: null },
    }));
    expect(lens.getByRole('heading', { name: /Storage bytes/ })).toBeTruthy();
    expect(lens.queryByRole('heading', { name: 'Pickle disassembly' })).toBeNull();
  });
});
