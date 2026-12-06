import { createElement } from 'react';
import { fireEvent, render, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { format } from '../index';
import { detectMp4, parseMp4, type Mp4Data } from '../parser';
import { mp4Samples } from '../sample';

const clean = mp4Samples[0].build();
const damaged = mp4Samples[1].build();
const ascii = (s: string) => Array.from(s, c => c.charCodeAt(0));

function box(type: string, payload: number[]) {
  const bytes = new Uint8Array(8 + payload.length);
  new DataView(bytes.buffer).setUint32(0, bytes.length);
  bytes.set(ascii(type), 4);
  bytes.set(payload, 8);
  return bytes;
}

function inspect(bytes: Uint8Array) {
  const parsed = parseMp4(bytes);
  const data = parsed.data as Mp4Data;
  const atom = (type: string) => data.atoms.find(a => a.type === type)!;
  const field = (type: string, key: string) => atom(type).region.fields?.find(f => f.key === key);
  return { parsed, ...data, atom, field };
}

describe('MP4 identification', () => {
  it('requires a framed file type box, independent of extension', () => {
    expect(format.extensions).toEqual(['mp4', 'm4a', 'mov']);
    for (const name of ['clip.mp4', 'audio.M4A', 'edit.mov', 'unknown.bin', undefined]) {
      expect(detectMp4(clean, name)).toBe(true);
      expect(detectMp4(new Uint8Array(20), name)).toBe(false);
    }
    for (const size of [0, 7, 8, 15, 23]) expect(detectMp4(clean.subarray(0, size))).toBe(false);
    expect(detectMp4(box('ftyp', [...ascii('isom'), 0, 0, 0, 0, 1]))).toBe(false);
    expect(detectMp4(box('ftyp', Array(8).fill(0)))).toBe(false);
    const extended = Uint8Array.from([0, 0, 0, 1, ...ascii('ftyp'), 0, 0, 0, 0, 0, 0, 0, 24,
      ...ascii('isom'), 0, 0, 0, 0]);
    expect(detectMp4(extended)).toBe(true);
    for (const signature of ['%PDF', 'PK\x03\x04', '\x7fELF', '\x89PNG', 'SQLite format 3', '\0asm']) {
      const other = new Uint8Array(32);
      other.set(ascii(signature));
      expect(detectMp4(other, 'renamed.mp4')).toBe(false);
    }
  });
});

describe('movie structure and fields', () => {
  it('resolves the nested track and accounts for each physical byte once', () => {
    const { parsed, atom, layout } = inspect(clean);
    expect(parsed.diagnostics).toEqual([]);
    expect(layout).toBe('moov before mdat');
    expect(parsed.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['ftyp', 0, 23], ['moov', 24, 571], ['mdat', 572, 591],
    ]);
    expect(atom('moov').region.children?.map(r => r.name)).toEqual(['mvhd', 'trak']);
    expect(atom('mdia').region.children?.map(r => r.name)).toEqual(['mdhd', 'hdlr', 'minf']);
    expect(atom('stbl')).toMatchObject({ start: 381, end: 571, depth: 4 });
    expect(parsed.bloat.reduce((sum, s) => sum + s.bytes, 0)).toBe(clean.length);
  });

  it('decodes both clocks, the sample description, and timing and chunk tables', () => {
    const backing = new Uint8Array(clean.length + 10);
    backing.set(clean, 5);
    const { field } = inspect(backing.subarray(5, 5 + clean.length));
    const exact = (key: string, value: string, offset: number, length: number) => ({ key, value, offset, length });
    expect(field('ftyp', 'Major brand')).toEqual(exact('Major brand', 'isom', 8, 4));
    expect(field('ftyp', 'Compatible brand 2')?.value).toBe('mp42');
    expect(field('mvhd', 'Timescale')).toEqual(exact('Timescale', '1000', 52, 4));
    expect(field('mvhd', 'Duration (ticks)')?.value).toBe('64');
    expect(field('tkhd', 'Track ID')?.value).toBe('1');
    expect(field('mdhd', 'Timescale')).toEqual(exact('Timescale', '48000', 268, 4));
    expect(field('mdhd', 'Duration (ticks)')?.value).toBe('3072');
    expect(field('mdhd', 'Language')?.value).toBe('und');
    expect(field('hdlr', 'Handler type')?.value).toBe('soun');
    expect(field('mp4a', 'Sample rate')?.value).toBe('48000');
    expect(field('stts', 'Sample delta [1]')?.value).toBe('1024');
    expect(field('stsc', 'Samples per chunk [1]')?.value).toBe('3');
    expect(field('stsz', 'Default sample size')?.value).toBe('4');
    expect(field('stco', 'Chunk offset [1]')).toEqual(exact('Chunk offset [1]', '580', 568, 4));
  });

  it('preserves wide clock values and handles zero-sized atoms ending at EOF', () => {
    const bytes = box('mvhd', Array(112).fill(0));
    const dv = new DataView(bytes.buffer);
    dv.setUint32(0, 0);
    bytes[8] = 1;
    dv.setUint32(28, 1000);
    dv.setBigUint64(32, 9007199254740993n);
    const { parsed, field } = inspect(bytes);
    expect(parsed.diagnostics).toEqual([]);
    expect(field('mvhd', 'Duration (ticks)')).toMatchObject({ value: '9007199254740993', offset: 32, length: 8 });
  });

  it('locates the damaged clock, late movie metadata and incomplete final box', () => {
    const { parsed, layout } = inspect(damaged);
    expect(layout).toBe('moov after mdat');
    expect(parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['ZERO_TIMESCALE', 288, 291], ['TRUNCATED_ATOM', 592, 611], ['MOOV_AFTER_MDAT', 44, 591],
    ]);
  });

  it('checks sample counts within the same track and bounds each counted table', () => {
    const bytes = clean.slice();
    const dv = new DataView(bytes.buffer);
    dv.setUint32(548, 5);
    dv.setUint32(564, 0xffffffff);
    expect(inspect(bytes).parsed.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['SHORT_TABLE', 564, 567], ['SAMPLE_COUNT_MISMATCH', 548, 551],
    ]);
    dv.setUint32(401, 2);
    expect(inspect(bytes).parsed.diagnostics.some(d => d.code === 'ENTRY_COUNT')).toBe(true);
  });

  it('clips a huge extended size to its parent and resumes at the next sibling', () => {
    const child = [0, 0, 0, 1, ...ascii('free'), ...Array(8).fill(255)];
    const bytes = Uint8Array.from([...box('moov', child), ...box('mdat', [])]);
    const { parsed, atom, field } = inspect(bytes);
    expect(parsed.diagnostics.map(d => d.code)).toEqual(['TRUNCATED_ATOM']);
    expect(atom('mdat').start).toBe(24);
    expect(atom('free').end).toBe(23);
    expect(field('free', 'Size')).toMatchObject({ value: '18446744073709551615', offset: 16, length: 8 });
  });

  it('stops at malformed headers and limits nesting and sibling count', () => {
    const small = Uint8Array.from([0, 0, 0, 4, ...ascii('mdat')]);
    expect(inspect(small).parsed.diagnostics[0].code).toBe('INVALID_ATOM_SIZE');
    expect(inspect(box('uuid', [])).parsed.diagnostics[0].code).toBe('TRUNCATED_ATOM');
    let tree = box('free', []);
    for (let i = 0; i < 40; i++) tree = box('moov', Array.from(tree));
    expect(inspect(tree).parsed.diagnostics[0].code).toBe('ATOM_LIMIT');
    const many = new Uint8Array(8 * 5001);
    const free = box('free', []);
    for (let i = 0; i < many.length; i += 8) many.set(free, i);
    expect(inspect(many).parsed.diagnostics[0].start).toBe(40000);
  });

  it.each(mp4Samples)('keeps every prefix of $fileName within its inclusive bounds', fixture => {
    const bytes = fixture.build();
    for (let n = 0; n <= bytes.length; n++) {
      const { atoms, parsed } = inspect(bytes.subarray(0, n));
      for (const a of atoms) {
        const inBounds = a.start >= 0 && a.start <= a.end && a.end < n;
        const fieldsFit = a.region.fields!.every(f =>
          f.offset! >= a.start && f.length! > 0 && f.offset! + f.length! <= a.end + 1);
        if (!inBounds || !fieldsFit) throw new Error(`Invalid ${a.type} range in ${n}-byte prefix`);
      }
      expect(parsed.diagnostics.every(d => d.start === undefined
        ? n === 0 : d.start >= 0 && d.start <= d.end! && d.end! < n)).toBe(true);
    }
  });
});

it('follows an external byte selection onto its tree page and selects an ancestor by keyboard', () => {
  const { parsed, atom } = inspect(clean);
  const onSelect = vi.fn();
  const lens = render(createElement(format.Lens, {
    bytes: clean, parsed, selection: { regionId: null, activeBytes: [568], hoverByte: null }, onSelect,
  }));
  const chunk = lens.getByRole('button', { name: 'Select stco at 0x0228' });
  expect(chunk.getAttribute('aria-pressed')).toBe('true');
  const table = lens.getByRole('button', { name: 'Select stbl at 0x017D' });
  fireEvent.keyDown(table, { key: 'Enter' });
  expect(onSelect).toHaveBeenCalledWith({ regionId: atom('stbl').region.id, activeBytes: [381], hoverByte: null });
  const overview = within(lens.getByLabelText('Top-level atoms scaled by file offset'));
  fireEvent.click(overview.getByRole('button', { name: 'Select mdat at 0x023C' }));
  expect(onSelect).toHaveBeenLastCalledWith({ regionId: atom('mdat').region.id, activeBytes: [572], hoverByte: null });
  fireEvent.click(lens.getByRole('button', { name: 'Chunk offset [1], 580, at 0x0238' }));
  expect(onSelect).toHaveBeenLastCalledWith({
    regionId: atom('stco').region.id, activeBytes: [568, 569, 570, 571], hoverByte: null,
  });
});
