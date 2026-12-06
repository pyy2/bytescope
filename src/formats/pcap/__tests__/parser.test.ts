import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { parsePcap, type Capture } from '../parser';
import { pcapSamples } from '../sample';

const clean = pcapSamples[0].build;
const forensic = pcapSamples[1].build;

describe('classic PCAP', () => {
  it('requires a complete supported magic even for .pcap filenames', () => {
    for (const bytes of [clean(), forensic()]) {
      expect(format.detect(bytes.subarray(0, 4), 'network.bin')).toBe(true);
      expect(format.detect(bytes.subarray(0, 3), 'network.pcap')).toBe(false);
    }
    for (const magic of [[0x0a, 0x0d, 0x0d, 0x0a], [0x89, 0x50, 0x4e, 0x47], [0, 0, 0, 0]]) {
      expect(format.detect(Uint8Array.from(magic), 'bad.pcap')).toBe(false);
    }
  });

  it('maps record and network fields to exact file offsets on a nonzero-offset view', () => {
    const backing = new Uint8Array(183);
    backing.set(clean(), 7);
    const result = parsePcap(backing.subarray(7));
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['Global header', 0, 23], ['Record #1', 24, 39], ['Ethernet', 40, 53],
      ['IPv4', 54, 73], ['UDP', 74, 81], ['Payload', 82, 85], ['Frame suffix', 86, 99],
      ['Record #2', 100, 115], ['Ethernet', 116, 129], ['IPv4', 130, 149],
      ['TCP', 150, 169], ['Frame suffix', 170, 175],
    ]);
    const fields = result.regions.flatMap(r => r.fields ?? []);
    for (const expected of [
      ['Version', '2.4', 4, 4], ['Snapshot length', '65535', 16, 4],
      ['Microseconds', '125000', 28, 4], ['Captured length', '60', 32, 4],
      ['Source MAC', '02:00:00:00:00:01', 46, 6], ['Destination IP', '192.0.2.2', 70, 4],
      ['Source port', '49152', 74, 2], ['Length', '12', 78, 2],
      ['Destination port', '443', 152, 2], ['Flags', '0x02', 163, 1],
    ]) {
      expect(fields.map(f => [f.key, f.value, f.offset, f.length])).toContainEqual(expected);
    }
    const { packets, order } = result.data as Capture;
    expect(order).toBe('Little-endian');
    expect(packets[1].timeUs - packets[0].timeUs).toBe(3400);
    expect(result.bloat.reduce((sum, item) => sum + item.bytes, 0)).toBe(176);
  });

  it('reads big-endian records and locates the interrupted frame', () => {
    const result = parsePcap(forensic());
    const data = result.data as Capture;
    expect(data.order).toBe('Big-endian');
    expect(data.packets[0]).toMatchObject({ protocol: 'UDP', captured: 60, timeUs: 1700000000125000 });
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'SHORT_RECORD_DATA', start: 108, end: 111,
    }));
    expect(result.diagnostics).toContainEqual(expect.objectContaining({
      code: 'SHORT_LAYER', start: 130, end: 139,
    }));
  });

  it('keeps region, field and diagnostic ranges inside every capture prefix', () => {
    for (const sample of pcapSamples) {
      const bytes = sample.build();
      for (let n = 0; n <= bytes.length; n++) {
        const result = parsePcap(bytes.subarray(0, n));
        for (const r of result.regions) {
          expect(r.start >= 0 && r.start <= r.end && r.end < n).toBe(true);
          for (const f of r.fields ?? []) {
            expect(f.offset! >= r.start && f.offset! + f.length! - 1 <= r.end).toBe(true);
          }
        }
        for (const d of result.diagnostics) {
          if (n) expect(d.start! >= 0 && d.start! <= d.end! && d.end! < n).toBe(true);
        }
        if (n < 24) expect(result.diagnostics).toHaveLength(1);
      }
    }
  });

  it('respects record boundaries, network byte order and IPv4 fragment offsets', () => {
    const bytes = clean();
    const view = new DataView(bytes.buffer);
    view.setUint16(60, 1);
    view.setUint32(104, 1234567, true);
    view.setUint32(108, 0xffffffff, true);
    bytes[162] = 0x10;
    const result = parsePcap(bytes);
    expect(result.regions.some(r => r.name === 'UDP' || r.name === 'TCP')).toBe(false);
    expect(result.diagnostics.map(d => d.code)).toEqual([
      'BAD_TIMESTAMP', 'CAPTURE_LENGTH', 'SHORT_RECORD_DATA', 'INVALID_TCP',
    ]);
    expect(result.regions.at(-1)?.end).toBe(bytes.length - 1);
  });

  it('keeps unknown link types opaque and advances over empty records', () => {
    const bytes = clean().subarray(0, 116);
    const view = new DataView(bytes.buffer);
    view.setUint32(20, 101, true);
    view.setUint32(108, 0, true);
    expect(parsePcap(bytes).regions.map(r => r.name)).toEqual([
      'Global header', 'Record #1', 'Payload', 'Record #2',
    ]);
  });
});

it('synchronizes timeline, selected transport layer and field bytes', () => {
  const bytes = clean();
  const parsed = parsePcap(bytes);
  const onSelect = vi.fn();
  const props = { bytes, parsed, onSelect };
  const lens = render(createElement(format.Lens, {
    ...props, selection: { regionId: null, activeBytes: [], hoverByte: null },
  }));
  const syn = lens.getByRole('button', { name: 'Packet 2, TCP, 60 bytes' });
  fireEvent.click(syn);
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'pcap-100', activeBytes: [100] });

  lens.rerender(createElement(format.Lens, {
    ...props, selection: { regionId: 'pcap-150', activeBytes: [163], hoverByte: null },
  }));
  expect(syn.getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(lens.getByRole('button', { name: 'Destination port · 443' }));
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'pcap-150', activeBytes: [152, 153] });
  lens.unmount();
});
