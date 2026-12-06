import { createElement } from 'react';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import type { DicomData } from '../parser';

const [calibration, interrupted] = format.samples;

describe('DICOM Part 10 detection', () => {
  it('requires the full DICM signature at offset 128, independent of name or preamble', () => {
    const bytes = calibration.build();
    bytes.fill(0xee, 0, 128);
    expect(format.extensions).toEqual(['dcm', 'dicom']);
    expect(format.detect(bytes, 'image.bin')).toBe(true);
    expect(format.detect(bytes.subarray(0, 132))).toBe(true);
    expect(format.detect(bytes.subarray(0, 131), 'short.dcm')).toBe(false);
    expect(format.detect(bytes.subarray(1), 'shifted.dicom')).toBe(false);
    bytes[129] = 0x69;
    expect(format.detect(bytes, 'lowercase.dcm')).toBe(false);
    expect(format.parse(bytes).diagnostics[0]).toMatchObject({ code: 'INVALID_PREFIX', start: 128, end: 131 });
  });
});

describe('explicit VR element boundaries', () => {
  it('decodes file meta, image attributes, and pixels from a nonzero-offset view', () => {
    const source = calibration.build();
    const padded = new Uint8Array(source.length + 7);
    padded.set(source, 3);
    const parsed = format.parse(padded.subarray(3, 3 + source.length));
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions.slice(0, 2)).toMatchObject([
      { id: 'preamble', start: 0, end: 127 }, { id: 'prefix', start: 128, end: 131 },
    ]);
    const data = parsed.data as DicomData;
    const tags = new Map(data.elements.map(e => [e.tag, e]));
    expect(tags.get('0002,0000')).toMatchObject({ start: 132, end: 143, value: '144', vr: 'UL' });
    expect(tags.get('0002,0001')).toMatchObject({ valueStart: 156, value: '00 01', end: 157 });
    expect(tags.get('0002,0010')).toMatchObject({
      start: 226, valueStart: 234, end: 253, vr: 'UI', value: '1.2.840.10008.1.2.1', isMeta: true,
    });
    expect(tags.get('0008,0060')).toMatchObject({ start: 380, end: 389, value: 'OT', isMeta: false });
    expect(tags.get('0010,0010')).toMatchObject({ start: 428, end: 435, declaredLength: 0, vr: 'PN' });
    expect(tags.get('0028,0010')).toMatchObject({ start: 594, valueStart: 602, end: 603, value: '16' });
    expect(tags.get('0028,0011')).toMatchObject({ start: 604, valueStart: 612, end: 613, value: '24' });
    expect(tags.get('7FE0,0010')).toMatchObject({
      start: 654, valueStart: 666, end: 1049, declaredLength: 384,
      fields: [
        { key: 'Tag', offset: 654, length: 4 }, { key: 'VR', offset: 658, length: 2 },
        { key: 'Reserved', offset: 660, length: 2 }, { key: 'Value length', offset: 662, length: 4 },
        { key: 'Value', offset: 666, length: 384 },
      ],
    });
    expect(parsed.bloat.reduce((sum, slice) => sum + slice.bytes, 0)).toBe(source.length);
  });

  it('reports the identifying value spans and the truncated pixel length field', () => {
    const parsed = format.parse(interrupted.build());
    expect(parsed.diagnostics).toMatchObject([
      { code: 'PHI_METADATA', severity: 'warning', start: 436, end: 449 },
      { code: 'PHI_METADATA', severity: 'warning', start: 458, end: 465 },
      { code: 'TRUNCATED_VALUE', severity: 'error', start: 684, end: 687 },
    ]);
    const data = parsed.data as DicomData;
    expect(data.elements.filter(e => e.sensitive).map(e => e.value)).toEqual(['Example^Robin', 'TEST-042']);
    expect(parsed.diagnostics.map(d => d.message).join(' ')).not.toContain('Example^Robin');
    expect(data.elements.at(-1)).toMatchObject({ valueStart: 688, end: 975, declaredLength: 384 });
  });

  it('uses little endian for file meta even when the dataset uses big endian', () => {
    const bytes = calibration.build().subarray(0, 298);
    bytes[252] = 0x32; // Change the last UID component to 2 (Explicit VR Big Endian).
    bytes.set([0, 0x28, 0, 0x10, 0x55, 0x53, 0, 2, 1, 2], 288);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect((parsed.data as DicomData).elements.at(-1)).toMatchObject({ tag: '0028,0010', value: '258' });
  });

  it('leaves unsupported dataset encodings and undefined-length values opaque', () => {
    const bytes = calibration.build();
    bytes[252] = 0x39;
    const unsupported = format.parse(bytes);
    expect(unsupported.diagnostics[0]).toMatchObject({ code: 'UNSUPPORTED_TRANSFER_SYNTAX', start: 288 });
    expect(unsupported.regions.at(-1)).toMatchObject({ id: 'remainder', start: 288, end: 1049 });

    const sequence = calibration.build();
    sequence.set([0x53, 0x51, 0, 0, 255, 255, 255, 255], 658);
    const parsed = format.parse(sequence);
    expect(parsed.diagnostics[0]).toMatchObject({ code: 'UNDEFINED_LENGTH', start: 662, end: 665 });
    expect(parsed.regions.at(-1)).toMatchObject({ id: 'remainder', start: 666, end: 1049 });
  });

  it('preserves PHI diagnostics and follows item lengths for encapsulated pixel data', () => {
    const bytes = Uint8Array.from([
      ...interrupted.build().subarray(0, 688),
      0xfe, 0xff, 0x00, 0xe0, 0, 0, 0, 0, // Empty Basic Offset Table
      0xfe, 0xff, 0x00, 0xe0, 8, 0, 0, 0, // Fragment header
      0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0, // Payload resembling a delimiter
      0xfe, 0xff, 0xdd, 0xe0, 0, 0, 0, 0, // Actual delimiter
      0xfc, 0xff, 0xfc, 0xff, 0x4f, 0x42, 0, 0, 0, 0, 0, 0, // Trailing padding element
    ]);
    bytes[252] = 0x35; // RLE Lossless UID
    bytes.fill(0xff, 684, 688);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics.map(d => d.code)).toEqual(['PHI_METADATA', 'PHI_METADATA']);
    const data = parsed.data as DicomData;
    expect(data.encapsulated).toBe(true);
    expect(data.elements.at(-2)).toMatchObject({ tag: '7FE0,0010', start: 676, end: 719 });
    expect(data.elements.at(-1)).toMatchObject({ start: 720, end: 731 });
  });

  it('localizes malformed headers and oversized lengths', () => {
    const bytes = calibration.build();
    bytes[140] = 0x01;
    bytes.set([0xff, 0xff], 384);
    const parsed = format.parse(bytes);
    expect(parsed.diagnostics).toMatchObject([
      { code: 'META_LENGTH_MISMATCH', start: 140, end: 143 },
      { code: 'INVALID_VR', start: 384, end: 385 },
    ]);
    const oversized = calibration.build();
    oversized.set([0xfe, 0xff, 0xff, 0xff], 662);
    expect(format.parse(oversized).diagnostics[0]).toMatchObject({ code: 'TRUNCATED_VALUE', start: 662, end: 665 });
  });

  it.each(format.samples)('returns bounded fields and diagnostics for every prefix of $id', sample => {
    const bytes = sample.build();
    for (let length = 0; length <= bytes.length; length++) {
      const parsed = format.parse(bytes.subarray(0, length));
      const invalidRegion = parsed.regions.find(r =>
        r.start < 0 || r.start > r.end || r.end >= length || r.fields?.some(f =>
          f.offset! < r.start || f.length! <= 0 || f.offset! + f.length! - 1 > r.end));
      const invalidDiagnostic = parsed.diagnostics.find(d => length
        ? d.start! < 0 || d.start! > d.end! || d.end! >= length
        : d.start !== undefined || d.end !== undefined);
      expect(invalidRegion, 'region at prefix ' + length).toBeUndefined();
      expect(invalidDiagnostic, 'diagnostic at prefix ' + length).toBeUndefined();
      if (!length) expect(parsed.diagnostics[0]?.severity).toBe('error');
    }
  });
});

describe('DICOM lens selection', () => {
  afterEach(cleanup);
  it('connects a pixel and an explicit VR field to their exact bytes in both directions', () => {
    const bytes = calibration.build();
    const parsed = format.parse(bytes);
    const onSelect = vi.fn();
    const props = { parsed, bytes, onSelect, selection: { regionId: null, activeBytes: [667], hoverByte: null } };
    const lens = render(createElement(format.Lens, props));
    expect(lens.getByRole('button', { name: 'Pixels 396 B' }).getAttribute('aria-pressed')).toBe('true');
    const title = lens.getByText('Row 2, column 1 · 0x02B2 · 24', { selector: 'title' });
    fireEvent.click(title.parentElement!);
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'element-654', activeBytes: [690] });
    fireEvent.keyDown(lens.getByRole('group', { name: /pixel matrix/i }), { key: 'ArrowDown' });
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'element-654', activeBytes: [691] });

    lens.rerender(createElement(format.Lens, { ...props, selection: { ...props.selection, activeBytes: [602] } }));
    expect(lens.getByRole('button', { name: 'Value 16' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(lens.getByRole('button', { name: 'VR US' }));
    expect(onSelect).toHaveBeenCalledWith({ regionId: 'element-594', activeBytes: [598] });
  });
});
