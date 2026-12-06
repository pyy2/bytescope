import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import type { DnsData } from '../parser';

const [clean, short] = format.samples;

describe('DNS wire packets', () => {
  it('detects complete questions and responses from framing', () => {
    const packet = clean.build();
    const query = packet.slice(0, 33);
    query[2] = 1;
    query[7] = 0;
    expect(format.detect(query, 'query.bin')).toBe(true);
    expect(format.detect(packet)).toBe(true);
    expect(format.detect(short.build(), 'case.DNS')).toBe(true);
    expect(format.detect(short.build())).toBe(false);
    expect(format.detect(packet.subarray(0, -1), 'case.dns')).toBe(false);
    expect(format.detect(new Uint8Array(12))).toBe(false);
    expect(format.detect(new Uint8Array(11), 'case.dns')).toBe(false);
    const extra = new Uint8Array(packet.length + 1);
    extra.set(packet);
    expect(format.detect(extra)).toBe(false);
  });

  it('rejects structurally sized packets with reserved header or question fields', () => {
    for (const [offset, value] of [[2, 0xf8], [3, 0x40], [30, 0], [32, 0]]) {
      const bytes = clean.build();
      bytes[offset] = value;
      expect(format.detect(bytes)).toBe(false);
    }
  });

  it('reflects a hex selection and follows the pointer back to its source label', () => {
    const bytes = clean.build();
    const onSelect = vi.fn();
    const props = {
      bytes,
      parsed: format.parse(bytes),
      selection: { regionId: 'Answer-1', activeBytes: [53], hoverByte: null },
      onSelect,
    };
    const lens = render(createElement(format.Lens, props));
    const pointer = lens.getByRole('button', { name: 'Pointer 0x0034' });
    expect(pointer.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(pointer);
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'Answer-1', activeBytes: [52, 53] });
    fireEvent.click(lens.getByRole('button', { name: 'Answer 1 · 0x002D' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'Answer-0', activeBytes: [45] });
    lens.rerender(createElement(format.Lens, {
      ...props, selection: { regionId: 'Answer-0', activeBytes: [45], hoverByte: null },
    }));
    expect(lens.getByRole('button', { name: 'edge' }).getAttribute('aria-pressed')).toBe('true');
    lens.unmount();
  });

  it('rejects competing signatures without a DNS extension', () => {
    for (const magic of ['\x89PNG\r\n\x1a\n', 'SQLite format 3\0', '\0asm', '%PDF-', 'PK\x03\x04', '\x7fELF']) {
      const bytes = clean.build();
      bytes.set(Array.from(magic, c => c.charCodeAt(0)));
      expect(format.detect(bytes, 'capture.bin')).toBe(false);
    }
  });

  it('maps header bits, labels, pointers and answers to exact packet-relative offsets', () => {
    const buffer = new Uint8Array(75);
    buffer.set(clean.build(), 7);
    const parsed = format.parse(buffer.subarray(7));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['DNS header', 0, 11], ['Question 1', 12, 32], ['Answer 1', 33, 51], ['Answer 2', 52, 67],
    ]);
    const [header, question, alias, address] = parsed.regions;
    expect(header.fields).toContainEqual({ key: 'Transaction ID', value: '0x4a31', offset: 0, length: 2 });
    expect(header.fields?.slice(1, 11).map(f => f.value)).toEqual(['1', '0', '1', '0', '1', '0', '0', '0', '0', '0']);
    expect(question.fields).toContainEqual({ key: 'QNAME', value: 'www.example.com.', offset: 12, length: 17 });
    expect(alias.fields).toContainEqual({ key: 'RDATA', value: 'edge.example.com.', offset: 45, length: 7 });
    expect(address.fields).toContainEqual({ key: 'TTL', value: '300', offset: 58, length: 4 });
    expect(address.fields).toContainEqual({ key: 'RDATA', value: '192.0.2.42', offset: 64, length: 4 });
    expect((parsed.data as DnsData).pointers.map(p => [p.offset, p.target])).toEqual([[33, 12], [50, 16], [52, 45]]);
  });

  it('reports the three-octet A record at its length field', () => {
    expect(format.parse(short.build()).diagnostics).toEqual([
      expect.objectContaining({ code: 'ADDRESS_LENGTH', start: 62, end: 63 }),
    ]);
  });

  it('rejects pointers to themselves, forward offsets, header bytes and label interiors', () => {
    for (const target of [33, 52, 2, 13, 255]) {
      const bytes = clean.build();
      bytes[34] = target;
      expect(format.parse(bytes).diagnostics).toContainEqual(expect.objectContaining({ code: 'INVALID_POINTER', start: 33 }));
      expect(format.detect(bytes)).toBe(false);
    }
  });

  it('bounds name decoding by RDLENGTH and resumes at the next answer', () => {
    const bytes = clean.build();
    bytes[50] = 4;
    bytes[53] = 12;
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics[0]).toMatchObject({ code: 'TRUNCATED_FIELD', start: 51 });
    expect(parsed.regions.at(-1)?.summary).toBe('www.example.com. A → 192.0.2.42');
  });

  it('consumes authority and additional sections in wire order', () => {
    const bytes = clean.build();
    bytes[7] = 0;
    bytes[9] = 1;
    bytes[11] = 1;
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.slice(2).map(r => r.name)).toEqual(['Authority 1', 'Additional 1']);
  });

  it.each(format.samples)('keeps regions and diagnostics in bounds for every prefix of $fileName', sample => {
    const bytes = sample.build();
    for (let size = 0; size <= bytes.length; size++) {
      const parsed = format.parse(bytes.subarray(0, size));
      if (size < bytes.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      for (const r of parsed.regions) {
        expect(r.start).toBeGreaterThanOrEqual(0);
        expect(r.end).toBeGreaterThanOrEqual(r.start);
        expect(r.end).toBeLessThan(size);
      }
      for (const d of parsed.diagnostics) {
        if (size === 0) expect(d.start).toBeUndefined();
        else {
          expect(d.start).toBeGreaterThanOrEqual(0);
          expect(d.end).toBeLessThan(size);
        }
      }
    }
  });
});
