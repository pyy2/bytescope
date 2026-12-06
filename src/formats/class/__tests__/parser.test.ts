import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';

const [healthy, forensic] = format.samples;

describe('JVM class files', () => {
  it('recognizes the signature without relying on the extension', () => {
    expect(format.detect(healthy.build(), 'raw.bin')).toBe(true);
    expect(format.detect(new Uint8Array([0xca, 0xfe, 0xba]))).toBe(false);
    expect(format.detect(new Uint8Array([0, 97, 115, 109]), 'fake.class')).toBe(false);
    expect(format.detect(Uint8Array.of(0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 2))).toBe(false);
  });

  it('maps the Java 17 class, its pool, and the attributes of its members', () => {
    const padded = new Uint8Array(200);
    padded.set(healthy.build(), 7);
    const parsed = format.parse(padded.subarray(7, 186));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.summary).toBe('Answer · Java 17');
    expect(parsed.regions.map(r => [r.id, r.start, r.end])).toEqual([
      ['header', 0, 7], ['pool', 8, 111], ['declaration', 112, 119],
      ['fields', 120, 137], ['methods', 138, 168], ['attributes', 169, 178],
    ]);
    const regions = flattenRegions(parsed.regions);
    const region = (id: string) => regions.find(r => r.id === id);
    expect(region('header')?.fields).toEqual([
      { key: 'Magic', value: '0xCAFEBABE', offset: 0, length: 4 },
      { key: 'Minor version', value: '0', offset: 4, length: 2 },
      { key: 'Major version', value: '61', offset: 6, length: 2 },
    ]);
    expect(region('cp-2')).toMatchObject({ start: 19, end: 21, summary: 'Answer' });
    expect(region('declaration')?.summary).toBe('public final super Answer extends java/lang/Object');
    expect(region('field-0')).toMatchObject({ name: 'VALUE', summary: 'public static final · I' });
    expect(region('attr-130')).toMatchObject({ name: 'ConstantValue', summary: '42', end: 137 });
    expect(region('method-0')).toMatchObject({ name: 'answer', summary: 'public static · ()I' });
    expect(region('code-162')).toMatchObject({ name: 'Bytecode', start: 162, end: 164 });
    expect(region('attr-171')).toMatchObject({ name: 'SourceFile', summary: 'Answer', end: 178 });
  });

  it('isolates the forensic overlay from the class attributes', () => {
    const bytes = forensic.build();
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toMatchObject([{
      code: 'CLASS_TRAILING_BYTES', severity: 'warning', start: 179, end: bytes.length - 1,
    }]);
    expect(parsed.regions.at(-1)).toMatchObject({ category: 'trailer', start: 179 });
    expect(parsed.bloat.reduce((n, slice) => n + slice.bytes, 0)).toBe(bytes.length);
  });

  it('returns bounded regions and diagnostics for every truncated prefix', () => {
    const bytes = healthy.build();
    for (let n = 0; n < bytes.length; n++) {
      const parsed = format.parse(bytes.subarray(0, n));
      expect(parsed.diagnostics.some(d => d.severity === 'error')).toBe(true);
      for (const r of flattenRegions(parsed.regions)) {
        expect(r.start >= 0 && r.start <= r.end && r.end < n).toBe(true);
      }
      for (const d of parsed.diagnostics) {
        if (n) expect(d.start! >= 0 && d.start! <= d.end! && d.end! < n).toBe(true);
      }
    }
  });

  it('locates unknown tags, broken pool links, and overflowing attribute lengths', () => {
    for (const [offset, value, start, code] of [
      [10, 99, 10, 'CLASS_UNKNOWN_TAG'],
      [21, 2, 20, 'CLASS_BAD_REFERENCE'],
      [150, 255, 150, 'CLASS_ATTRIBUTE_LENGTH'],
    ] as const) {
      const bytes = healthy.build();
      bytes[offset] = value;
      expect(format.parse(bytes).diagnostics).toContainEqual(expect.objectContaining({ code, start }));
    }
  });

  it('decodes modified UTF-8 and accounts for reserved slots after wide constants', () => {
    const original = healthy.build();
    const extra = [
      5, 255, 255, 255, 255, 255, 255, 255, 254,
      1, 0, 8, 0xc0, 0x80, 0xed, 0xa0, 0xbd, 0xed, 0xb8, 0x80,
    ];
    const bytes = Uint8Array.from([...original.subarray(0, 112), ...extra, ...original.subarray(112)]);
    bytes[9] = 16;
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[1].children?.slice(-2)).toMatchObject([
      { id: 'cp-13', summary: '-2' }, { id: 'cp-15', summary: '\0😀' },
    ]);
  });
});

it('synchronizes lens navigation with ByteScope selection', () => {
  const bytes = healthy.build();
  const parsed = format.parse(bytes);
  const host = document.createElement('div');
  const root = createRoot(host);
  const onSelect = vi.fn();
  const show = (regionId: string, offset: number) => flushSync(() => {
    root.render(createElement(format.Lens, {
      parsed, bytes, onSelect, selection: { regionId, activeBytes: [offset], hoverByte: null },
    }));
  });
  try {
    show('cp-2', 20);
    const entry = host.querySelector('section button[aria-pressed="true"]');
    expect(entry?.textContent).toContain('#2 Class');
    host.querySelector<HTMLButtonElement>('button[title="Jump to constant pool entry"]')?.click();
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'cp-1', activeBytes: [10] });

    show('code-162', 163);
    expect(host.querySelector('nav button[aria-pressed="true"]')?.textContent).toBe('Methods');
    expect(host.querySelectorAll('section button[aria-pressed="true"]')).toHaveLength(3);
  } finally {
    root.unmount();
  }
});
