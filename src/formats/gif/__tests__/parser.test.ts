import { describe, expect, it } from 'vitest';
import { detectGif, parseGif, type GifParsedData } from '../parser';
import { buildGifForensicSample, buildGifSample } from '../sample';

describe('GIF parser', () => {
  it('detects GIF87a and GIF89a signatures, and rejects unrelated data', () => {
    expect(detectGif(buildGifSample())).toBe(true);
    expect(detectGif(new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61]))).toBe(true);
    expect(detectGif(new Uint8Array([0x50, 0x4e, 0x47, 0x00, 0x00, 0x00]))).toBe(false);
    expect(detectGif(new Uint8Array(), 'animation.GIF')).toBe(true);
  });

  it('decodes exact canonical offsets, screen fields, palette, frame delay, and LZW blocks', () => {
    const bytes = buildGifSample();
    const parsed = parseGif(bytes);
    const data = parsed.data as GifParsedData;
    const header = parsed.regions.find((region) => region.id === 'gif-header');
    const screen = parsed.regions.find((region) => region.id === 'gif-logical-screen');
    const palette = parsed.regions.find((region) => region.id === 'gif-global-color-table');
    const control = parsed.regions.find((region) => region.id === 'gif-gce-19');
    const descriptor = parsed.regions.find((region) => region.id === 'gif-frame-0-descriptor');
    const lzwSize = parsed.regions.find((region) => region.id === 'gif-frame-0-lzw-code-size');
    const lzwData = parsed.regions.find((region) => region.id === 'gif-frame-0-lzw-data');
    const trailer = parsed.regions.find((region) => region.id === 'gif-trailer');

    expect(header && [header.start, header.end]).toEqual([0, 5]);
    expect(screen && [screen.start, screen.end]).toEqual([6, 12]);
    expect(screen?.fields?.map((field) => [field.key, field.value, field.offset])).toEqual([
      ['Width', '1 px', 6],
      ['Height', '1 px', 8],
      ['Packed flags', '0x80', 10],
      ['Background index', '0', 11],
      ['Pixel aspect ratio', '0', 12],
    ]);
    expect(palette && [palette.start, palette.end]).toEqual([13, 18]);
    expect(data.version).toBe('89a');
    expect(data.width).toBe(1);
    expect(data.height).toBe(1);
    expect(data.globalColorTable.map(({ index, hex, start, end }) => [index, hex, start, end])).toEqual([
      [0, '#000000', 13, 15],
      [1, '#FFFFFF', 16, 18],
    ]);
    expect(control && [control.start, control.end]).toEqual([19, 26]);
    expect(control?.fields?.find((field) => field.key === 'Delay')).toEqual({
      key: 'Delay',
      value: '10 cs (0.10 s)',
      offset: 23,
      length: 2,
    });
    expect(descriptor && [descriptor.start, descriptor.end]).toEqual([27, 36]);
    expect(lzwSize && [lzwSize.start, lzwSize.end]).toEqual([37, 37]);
    expect(lzwData && [lzwData.start, lzwData.end]).toEqual([38, 41]);
    expect(trailer && [trailer.start, trailer.end]).toEqual([42, 42]);
    expect(data.frames).toEqual([
      {
        index: 0,
        descriptorStart: 27,
        descriptorEnd: 36,
        imageEnd: 41,
        left: 0,
        top: 0,
        width: 1,
        height: 1,
        interlaced: false,
        localColorTable: false,
        delayCs: 10,
        disposalMethod: 1,
        transparentIndex: 0,
        lzwMinCodeSize: 2,
        lzwDataBytes: 2,
        lzwSubBlocks: 1,
      },
    ]);
    expect(parsed.diagnostics).toEqual([]);
  });

  it('reports the malformed graphic control terminator and polyglot tail', () => {
    const parsed = parseGif(buildGifForensicSample());
    const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);

    expect(codes).toContain('INVALID_GRAPHIC_CONTROL_TERMINATOR');
    expect(codes).toContain('TRAILING_DATA_AFTER_TRAILER');
    expect(parsed.regions.find((region) => region.id === 'gif-trailing-data')?.start).toBe(43);
  });

  it('never throws for empty or truncated prefixes and keeps every region within the buffer', () => {
    const complete = buildGifSample();
    for (let length = 0; length <= complete.length; length += 1) {
      const parsed = parseGif(complete.subarray(0, length));
      expect(parsed.formatId).toBe('gif');
      expect(() => parsed.regions.forEach((region) => {
        expect(region.start).toBeGreaterThanOrEqual(0);
        expect(region.end).toBeGreaterThanOrEqual(region.start);
        expect(region.end).toBeLessThan(length);
      })).not.toThrow();
    }
  });
});
