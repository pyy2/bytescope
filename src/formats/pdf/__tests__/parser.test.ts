import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import { detectPdf, parsePdf, type PdfData } from '../parser';
import { samples } from '../sample';

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const page = samples[0].build();
const draft = samples[1].build();
const parse = (text: string) => parsePdf(encode(text));
const inspect = (bytes: Uint8Array) => {
  const result = parsePdf(bytes);
  return { ...result, data: result.data as PdfData };
};

describe('PDF Document', () => {
  it('requires the exact five-byte magic at offset zero regardless of suffix', () => {
    expect(format.extensions).toEqual(['pdf']);
    expect(format.detect(page, 'scan.bin')).toBe(true);
    for (const text of ['%PD', '%pdf-1.4', ' %PDF-1.4', 'PK\x03\x04', 'SQLite format 3', '\0asm']) {
      expect(detectPdf(encode(text), 'scan.pdf')).toBe(false);
    }
  });

  it('decodes catalog references, stream framing and the classic revision at exact offsets', () => {
    const { regions, diagnostics, data } = inspect(page);
    expect(diagnostics).toEqual([]);
    expect(regions[0]).toMatchObject({ start: 0, end: 7, fields: [{ key: 'Version', value: '1.4', offset: 5, length: 3 }] });
    expect(data.objects.map(o => [o.start, o.end])).toEqual([[9, 56], [58, 113], [115, 217], [219, 298]]);
    expect(data.objects[0].fields).toContainEqual({ key: 'Pages', value: '2 0 R', offset: 42, length: 5 });
    expect(data.objects[2].fields).toContainEqual(expect.objectContaining({ key: 'MediaBox', value: '[0 0 120 100]' }));
    expect(data.objects[3].fields).toContainEqual({ key: 'Length', value: '32', offset: 238, length: 2 });
    expect(regions.find(r => r.category === 'payload')).toMatchObject({ start: 251, end: 282 });
    expect(data.entries.map(e => [e.number, e.start, e.target?.start])).toEqual([
      [0, 309, undefined], [1, 329, 9], [2, 349, 58], [3, 369, 115], [4, 389, 219],
    ]);
    expect(data.entries[0]).toMatchObject({ used: false, offset: 0, gen: 65535, end: 326 });
    expect(regions.find(r => r.name === 'Trailer')?.fields).toContainEqual({ key: 'Root', value: '1 0 R', offset: 434, length: 5 });
    expect(regions.find(r => r.name === 'Index pointer')?.fields).toEqual([{ key: 'startxref', value: '300', offset: 453, length: 3 }]);
    expect(data.revisions[0]).toMatchObject({ start: 457, end: 461 });
  });

  it('locates both versions of page content, metadata and the post-EOF note', () => {
    const { diagnostics, data, regions, bloat } = inspect(draft);
    expect(data.revisions.map(r => r.start)).toEqual([603, 789]);
    expect(data.entries.filter(e => e.number === 4).map(e => e.target?.start)).toEqual([219, 609]);
    expect(regions.filter(r => r.category === 'payload').map(r => decode(draft.subarray(r.start, r.end + 1))))
      .toEqual(['% Internal proof: unreleased plate 17\n', ''].map(prefix => prefix + '0.2 0.5 0.8 rg 20 20 80 50 re f\n'));
    expect(diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['retained-author', 357, 373], ['retained-subject', 384, 402],
      ['earlier-object', 219, 336], ['after-eof', 795, 839],
    ]);
    expect(bloat[0]).toMatchObject({ bytes: 45, regionId: 'padding-795' });
  });

  it('reads escaped names, PDF string escapes, nested strings and UTF-16 hex metadata', () => {
    const pdf = parse('%PDF-1.7\r1 2 obj<</Au#74hor(A\\040B (Lab)\\)) /Title<FEFF00480069>>>endobj\r');
    expect(pdf.regions[1].fields?.map(f => f.value)).toEqual(['1', '2', 'A B (Lab))', 'Hi']);
    expect(pdf.diagnostics.map(d => d.code)).toContain('retained-author');
  });

  it('skips binary stream bodies by byte length, including embedded PDF syntax', () => {
    const body = '\0\rendstream\nendobj\n%%EOF\n3 0 obj';
    const bytes = encode(`!%PDF-1.5\r\n2 0 obj<</Length ${body.length} /Filter /FlateDecode>>stream\r\n${body}\rendstream endobj`).subarray(1);
    const { regions, data } = inspect(bytes);
    expect(data.objects).toHaveLength(1);
    expect(data.revisions).toHaveLength(0);
    const payload = regions.find(r => r.category === 'payload')!;
    expect(decode(bytes.subarray(payload.start, payload.end + 1))).toBe(body);
    expect(payload.summary).toContain('/FlateDecode');
  });

  it('recovers stream extent and reports damaged pointers and short xref subsections', () => {
    const bad = decode(page).replace('/Length 32', '/Length 99').replace('0000000009', '0000000010')
      .replace('0 5\n', '0 6\n').replace('startxref\n300', 'startxref\n301');
    const parsed = parse(bad);
    expect(parsed.diagnostics.map(d => [d.code, d.start])).toEqual([
      ['stream-length', 238], ['xref-row', 409], ['xref-entry-target', 329], ['xref-target', 453],
    ]);
    expect(parsed.regions.find(r => r.category === 'payload')?.end).toBe(281);
    expect(parse(decode(draft).replace('/Prev 414', '/Prev 919')).diagnostics).toContainEqual(expect.objectContaining({ code: 'xref-target' }));
  });

  it('identifies an xref stream target and a redaction annotation without interpreting filtered bytes', () => {
    const prefix = '%PDF-1.7\n1 0 obj<</Subtype /Redact>>endobj\n';
    const pdf = parse(prefix + '2 0 obj<</Type /XRef /Filter /FlateDecode /Length 3>>stream\nabc\nendstream endobj\n'
      + 'startxref\n' + prefix.length + '\n%%EOF\nappended %%EOF');
    expect(pdf.diagnostics.map(d => d.code)).toEqual(['redact-annotation', 'xref-stream', 'after-eof']);
    expect(pdf.regions.find(r => r.category === 'payload')?.fields?.some(f => f.key === 'Preview')).toBe(false);
  });

  it('recovers a CRLF-delimited stream with an indirect length and records the inferred extent', () => {
    const parsed = parse('%PDF-1.4\n3 0 obj<</Length 4 0 R>>stream\r\nabc\r\nendstream endobj\n4 0 obj\n3\nendobj');
    expect(parsed.diagnostics.map(d => d.code)).toContain('inferred-stream-end');
    expect(parsed.regions.find(r => r.category === 'payload')?.summary).toBe('3 bytes · unfiltered');
  });

  it.each(samples)('keeps byte ranges valid at every truncation of $fileName', sample => {
    const bytes = sample.build();
    for (let length = 0; length <= bytes.length; length++) {
      const parsed = parsePdf(bytes.subarray(0, length));
      for (const r of flattenRegions(parsed.regions)) {
        if (r.start < 0 || r.start > r.end || r.end >= length) throw Error(`Invalid ${r.id} at length ${length}`);
        for (const f of r.fields ?? []) {
          if (f.offset != null && (f.offset < r.start || f.offset + (f.length ?? 1) - 1 > r.end)) throw Error(`Invalid ${f.key}`);
        }
      }
      expect(parsed.diagnostics.every(d => length ? d.start! >= 0 && d.start! <= d.end! && d.end! < length : d.start == null)).toBe(true);
    }
  });

  it('synchronizes SVG lookup nodes and evidence markers with byte selections', () => {
    const parsed = inspect(draft);
    const onSelect = vi.fn();
    const lens = (offset: number, id: string) => createElement(format.Lens, {
      parsed, bytes: draft, onSelect, selection: { regionId: id, activeBytes: [offset], hoverByte: null },
    });
    const view = render(lens(699, 'row-699'));
    fireEvent.click(view.getByRole('button', { name: 'Select Object 4 · 0 at 609' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'metadata-609', activeBytes: [609], hoverByte: 609 });
    view.rerender(lens(260, 'payload-251'));
    expect(view.getByText(/unreleased plate 17/)).toBeTruthy();
    fireEvent.keyDown(view.getByRole('button', { name: 'Select xref entry 4' }), { key: 'Enter' });
    expect(onSelect.mock.lastCall?.[0].activeBytes).toEqual([503]);
    fireEvent.click(view.getByRole('button', { name: /Readable \/Author/ }));
    expect(onSelect.mock.lastCall?.[0].activeBytes).toEqual([357]);
  });
});
