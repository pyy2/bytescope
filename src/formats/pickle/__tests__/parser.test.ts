import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { type PickleData, detectPickle, parsePickle } from '../parser';
import { pickleSamples } from '../sample';

const ascii = (text: string) => new TextEncoder().encode(text);
const hex = (text: string) => Uint8Array.from(text.split(/\s+/), byte => parseInt(byte, 16));
function inspect(bytes: Uint8Array) {
  const parsed = parsePickle(bytes);
  return { ...parsed, data: parsed.data as PickleData };
}

describe('pickle recognition', () => {
  // CPython pickle.dumps({'x': [1, 2]}, protocol=p)
  const protocol1 = '7d 71 00 58 01 00 00 00 78 71 01 5d 71 02 28 4b 01 4b 02 65 73 2e';
  const framed = '95 10 00 00 00 00 00 00 00 7d 94 8c 01 78 94 5d 94 28 4b 01 4b 02 65 73 2e';
  const streams = [
    ascii('(dp0\nVx\np1\n(lp2\nI1\naI2\nas.'), hex(protocol1),
    hex(`80 02 ${protocol1}`), hex(`80 03 ${protocol1}`),
    hex(`80 04 ${framed}`), hex(`80 05 ${framed}`),
  ];
  it.each(streams.map((bytes, protocol) => ({ bytes, protocol })))('reads protocol $protocol', ({ bytes, protocol }) => {
    for (const filename of [undefined, 'saved.PKL', 'saved.pickle', 'saved.joblib']) {
      expect(detectPickle(bytes, filename)).toBe(true);
    }
    const parsed = inspect(bytes);
    expect(parsed.data.protocol).toBe(protocol);
    expect(parsed.data.result?.label).toBe('dict');
    expect(parsed.diagnostics).toEqual([]);
  });

  it('requires complete framing and rejects unrelated magic even with a pickle extension', () => {
    const wrong = [
      new Uint8Array(), ascii('plain text.'), ascii('%PDF-1.4'), ascii('SQLite format 3\0'),
      hex('89 50 4e 47 0d 0a 1a 0a'), hex('00 61 73 6d'), hex('7f 45 4c 46'),
      hex('50 4b 03 04 0a 2e'), hex('80 01 4e 2e'), hex('80 06 4e 2e'),
      hex('80 04 2e'), hex('80 04 4e'), hex('80 04 8c 01 2e'), ascii('Ibad\n.'),
    ];
    for (const bytes of wrong) {
      expect(detectPickle(bytes)).toBe(false);
      expect(detectPickle(bytes, 'fake.pkl')).toBe(false);
    }
  });
});

describe('instruction boundaries and VM state', () => {
  it('disassembles the framed sensor record at exact file-relative offsets', () => {
    const bytes = pickleSamples[0].build();
    const padded = new Uint8Array(bytes.length + 7);
    padded.set(bytes, 3);
    const parsed = inspect(padded.subarray(3, 3 + bytes.length));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data.trace.map(op => [op.start, op.end, op.name])).toEqual([
      [0, 1, 'PROTO'], [2, 10, 'FRAME'], [11, 11, 'EMPTY_DICT'],
      [12, 12, 'MEMOIZE'], [13, 13, 'MARK'], [14, 21, 'SHORT_BINUNICODE'],
      [22, 22, 'MEMOIZE'], [23, 29, 'SHORT_BINUNICODE'], [30, 30, 'MEMOIZE'],
      [31, 40, 'SHORT_BINUNICODE'], [41, 41, 'MEMOIZE'], [42, 42, 'EMPTY_LIST'],
      [43, 43, 'MEMOIZE'], [44, 44, 'MARK'], [45, 46, 'BININT1'], [47, 48, 'BININT1'],
      [49, 49, 'APPENDS'], [50, 50, 'SETITEMS'], [51, 51, 'STOP'],
    ]);
    expect(parsed.data).toMatchObject({ protocol: 4, frames: 1, peak: 9, result: { label: 'dict', origin: 11 } });
    expect(parsed.regions[1].fields).toContainEqual({ key: 'Operand', value: '41', offset: 3, length: 8 });
    expect(parsed.data.trace[7].operand).toBe('"north"');
    expect(parsed.data.trace[15].top.at(-1)?.label).toBe('21');
    expect(parsed.data.trace[16]).toMatchObject({ before: 9, after: 6, memoSize: 5, effect: 'Add 2 items' });
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(bytes.length);
  });

  it.each([
    ['NONE', '4e', 'None'],
    ['NEWTRUE', '88', 'True'],
    ['BININT2', '4d ff 01', '511'],
    ['SHORT_BINBYTES', '43 02 80 ff', 'bytes[2] 80 ff'],
    ['BINBYTES', '42 02 00 00 00 80 2e', 'bytes[2] 80 2e'],
    ['SHORT_BINSTRING', '55 01 61', '"a"'],
    ['BINSTRING', '54 02 00 00 00 61 62', '"ab"'],
    ['TUPLE', '28 4e 74', 'tuple'],
    ['TUPLE1', '4e 85', 'tuple'],
    ['TUPLE2', '4e 32 86', 'tuple'],
    ['TUPLE3', '4e 32 32 87', 'tuple'],
    ['POP_MARK', '4e 28 28 30 31', 'None'],
    ['BINFLOAT', '47 3f f8 00 00 00 00 00 00', '1.5'],
    ['BININT', '4a fe ff ff ff', '-2'],
    ['LONG1', '8a 02 00 ff', '-256'],
    ['LONG4', '8b 02 00 00 00 ff 00', '255'],
    ['BINUNICODE8', '8d 02 00 00 00 00 00 00 00 c3 a9', '"é"'],
    ['BINBYTES8', '8e 02 00 00 00 00 00 00 00 80 2e', 'bytes[2] 80 2e'],
    ['BYTEARRAY8', '96 01 00 00 00 00 00 00 00 61', 'bytearray[1] 61'],
    ['READONLY_BUFFER', '97 98', 'read-only buffer'],
    ['FROZENSET', '28 4e 91', 'frozenset'],
    ['ADDITEMS', '8f 28 4e 90', 'set'],
  ])('decodes %s', (_, body, label) => {
    const parsed = inspect(hex(`80 05 ${body} 2e`));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data.result?.label).toBe(label);
  });

  it('preserves lone surrogates in Python UTF-8 and reads textual numbers', () => {
    expect(inspect(hex('80 04 8c 03 ed a0 80 2e')).data.result?.text).toBe('\ud800');
    expect(inspect(ascii('F-1.5\n.')).data.result?.label).toBe('-1.5');
    expect(inspect(ascii('L12345678901234567890L\n.')).data.result?.label).toBe('12345678901234567890L');
  });

  it('handles adjacent frames, empty frames and unframed operations', () => {
    const stream = hex('80 04 95 00 00 00 00 00 00 00 00 4e 95 01 00 00 00 00 00 00 00 2e');
    const parsed = inspect(stream);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data.frames).toBe(2);
    expect(parsed.data.result?.label).toBe('None');
  });

  it('decodes legacy Unicode and byte escapes', () => {
    expect(inspect(ascii('Vnorth\\u2603\n.')).data.result?.text).toBe('north☃');
    expect(inspect(ascii("S'\\x61\\142\\n'\n.")).data.result?.text).toBe('ab\n');
  });

  it('keeps sparse memo indices distinct from the next MEMOIZE slot', () => {
    const parsed = inspect(hex('80 04 4b 07 72 ff ff ff 7f 30 4e 94 30 68 01 30 6a ff ff ff 7f 2e'));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.data.result).toMatchObject({ label: '7', origin: 2 });
    expect(parsed.data.trace.at(-1)?.memoSize).toBe(2);
  });

  it.each([
    ['INST', '(ibuiltins\nlist\n.'],
    ['OBJ', '(cbuiltins\nlist\no.'],
    ['REDUCE', 'cbuiltins\nlist\n)R.'],
    ['BUILD', 'cbuiltins\nlist\n)R}b.'],
  ])('symbolically follows %s', (name, stream) => {
    const parsed = inspect(ascii(stream));
    expect(parsed.data.trace.some(op => op.name === name)).toBe(true);
    expect(parsed.data.result?.label).toBe('object from builtins.list');
    expect(parsed.diagnostics.every(d => d.code === 'OBJECT_HOOK')).toBe(true);
  });

  it.each([['NEWOBJ', [0x29, 0x81]], ['NEWOBJ_EX', [0x29, 0x7d, 0x92]]] as const)(
    'follows %s', (_, body) => {
      const bytes = Uint8Array.of(0x80, 4, ...ascii('cbuiltins\nlist\n'), ...body, 0x2e);
      expect(inspect(bytes).data.result?.label).toBe('object from builtins.list');
    },
  );

  it.each([
    ['82 ff', 'EXTENSION_LOOKUP'], ['83 10 01', 'EXTENSION_LOOKUP'],
    ['84 00 00 01 00', 'EXTENSION_LOOKUP'], ['50 78 0a', 'PERSISTENT_ID'],
    ['4b 01 51', 'PERSISTENT_ID'],
  ])('reports external lookup %s', (body, code) => {
    const parsed = inspect(hex(`80 04 ${body} 2e`));
    expect(parsed.diagnostics.map(d => d.code)).toEqual([code]);
    expect(parsed.data.result).toBeDefined();
  });
});

describe('forensic findings', () => {
  it('flags the reference in the callback registry and still reaches STOP', () => {
    const bytes = pickleSamples[1].build();
    expect(detectPickle(bytes)).toBe(true);
    const parsed = inspect(bytes);
    expect(parsed.diagnostics).toEqual([{
      severity: 'error', code: 'CRITICAL_RCE', start: 72, end: 72,
      message: expect.stringContaining('Resolve posix.system'),
    }]);
    expect(parsed.data.result?.label).toBe('dict');
  });

  it.each([
    ['os', 'system'], ['posix', 'system'], ['subprocess', 'Popen'],
    ['builtins', 'eval'], ['builtins', 'exec'], ['importlib', 'import_module'],
    ['socket', 'socket'], ['pip._internal', 'main'], ['torch._utils', '_rebuild_tensor'],
  ])('recognizes a global reference to %s.%s', (module, symbol) => {
    const bytes = ascii(`c${module}\n${symbol}\n.`);
    expect(inspect(bytes).diagnostics[0]).toMatchObject({
      code: 'CRITICAL_RCE', start: 0, end: bytes.length - 2,
    });
  });

  it('resolves memoized STACK_GLOBAL strings without flagging coincidental text', () => {
    const prefix = ascii('Vposix\np0\n0Vsystem\np1\n0g0\ng1\n');
    const bytes = Uint8Array.of(0x80, 4, ...prefix, 0x93, 0x2e);
    expect(inspect(bytes).diagnostics[0]).toMatchObject({ code: 'CRITICAL_RCE', start: bytes.length - 2 });
    expect(inspect(ascii('Vposix.system\n.')).diagnostics).toEqual([]);
    expect(inspect(ascii('cmy.subprocess\nPopen\n.')).diagnostics).toEqual([]);
  });

  it('keeps scanning for critical references beyond the detailed trace budget', () => {
    const bytes = ascii('N0'.repeat(12_010) + 'cposix\nsystem\n.');
    const parsed = inspect(bytes);
    expect(parsed.diagnostics.map(d => d.code)).toContain('CONDENSED_TRACE');
    expect(parsed.data.trace.at(-2)).toMatchObject({ name: 'GLOBAL', critical: true, ordinal: 24_021 });
    expect(parsed.data.result?.global).toBe('posix.system');
    expect(parsed.bloat.reduce((sum, b) => sum + b.bytes, 0)).toBe(bytes.length);
  });

  it('keeps trailing bytes outside the first stream', () => {
    const bytes = Uint8Array.of(...pickleSamples[0].build(), 0x4e, 0x2e);
    const parsed = inspect(bytes);
    expect(parsed.diagnostics).toMatchObject([{ code: 'TRAILING_BYTES', start: 52, end: 53 }]);
    expect(parsed.regions.at(-1)?.id).toBe('pickle-rest');
  });
});

describe('fault isolation', () => {
  it.each([
    ['68 04 2e', 'MISSING_MEMO'], ['31 2e', 'MISSING_MARK'], ['28 32 2e', 'STACK_UNDERFLOW'],
    ['8d ff ff ff ff ff ff ff ff', 'INVALID_OPERAND'], ['8b ff ff ff ff', 'INVALID_OPERAND'],
    ['80 04 8c 02 c2 ff 2e', 'INVALID_OPERAND'],
    ['80 04 95 02 00 00 00 00 00 00 00 8c 01 61 2e', 'FRAME_BOUNDARY'],
    ['80 04 95 ff 00 00 00 00 00 00 00 4e 2e', 'TRUNCATED_FRAME'], ['ff', 'UNKNOWN_OPCODE'],
  ])('locates the fault in %s', (body, code) => {
    const bytes = hex(body);
    const parsed = inspect(bytes);
    const error = parsed.diagnostics.find(d => d.code === code);
    expect(error?.start).toBeGreaterThanOrEqual(0);
    expect(error?.end).toBeLessThan(bytes.length);
    expect(detectPickle(bytes)).toBe(false);
  });

  it('covers every byte and returns diagnostics for every incomplete fixture prefix', () => {
    for (const sample of pickleSamples) {
      const full = sample.build();
      for (let i = 0; i <= full.length; i++) {
        const bytes = full.subarray(0, i);
        const parsed = inspect(bytes);
        expect(detectPickle(bytes, sample.fileName)).toBe(i === full.length);
        if (i < full.length) expect(parsed.diagnostics.some(d => d.severity === 'error')).toBe(true);
        let next = 0;
        for (const r of parsed.regions) {
          expect(r.start).toBe(next);
          expect(r.end).toBeGreaterThanOrEqual(next);
          next = r.end + 1;
        }
        expect(next).toBe(i);
      }
    }
  });
});

afterEach(cleanup);
it('maps a finding to hex selection and an operand byte back to its trace step', () => {
  const bytes = pickleSamples[1].build();
  const parsed = inspect(bytes);
  const onSelect = vi.fn();
  const props = { bytes, parsed, onSelect, selection: { regionId: null, activeBytes: [] as number[], hoverByte: null } };
  const view = render(createElement(format.Lens, props));
  fireEvent.click(view.getByRole('button', { name: /CRITICAL RCE/ }));
  expect(onSelect).toHaveBeenCalledWith({ regionId: 'pickle-72', activeBytes: [72], hoverByte: 72 });
  view.rerender(createElement(format.Lens, { ...props, selection: { ...props.selection, activeBytes: [67] } }));
  expect(view.getByRole('button', { pressed: true }).textContent).toContain('SHORT_BINUNICODE "system"');
  fireEvent.click(view.getByRole('button', { name: 'Next' }));
  expect(onSelect.mock.lastCall?.[0].regionId).toBe('pickle-71');
});
