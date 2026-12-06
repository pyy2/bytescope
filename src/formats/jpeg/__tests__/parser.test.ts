import { describe, expect, it } from 'vitest';
import { detectJpeg, parseJpeg } from '../parser';
import { buildJpegForensicSample, buildJpegSample } from '../sample';

describe('JPEG parser', () => {
  it('detects JPEG magic and file extensions, and rejects unrelated data', () => {
    expect(detectJpeg(buildJpegSample())).toBe(true);
    expect(detectJpeg(new Uint8Array([0xff, 0xd8, 0xff, 0x00]))).toBe(true);
    expect(detectJpeg(new Uint8Array([0x01, 0x02, 0x03]))).toBe(false);
    expect(detectJpeg(new Uint8Array(), 'photo.JPEG')).toBe(true);
    expect(detectJpeg(new Uint8Array(), 'photo.png')).toBe(false);
  });

  it('decodes canonical marker offsets, frame fields, and quantization coefficients', () => {
    const bytes = buildJpegSample();
    const parsed = parseJpeg(bytes);
    const data = parsed.data as {
      width: number;
      height: number;
      precision: number;
      hasExif: boolean;
      hasGps: boolean;
      markers: Array<{ name: string; start: number; end: number }>;
      components: Array<{ id: number; horizontalSampling: number; verticalSampling: number; quantizationTable: number }>;
      quantizationTables: Array<{ id: number; precision: number; values: number[]; valuesStart: number }>;
    };

    expect(data.markers.map((marker) => [marker.name, marker.start, marker.end])).toEqual([
      ['SOI', 0, 1],
      ['APP0', 2, 19],
      ['APP1', 20, 55],
      ['DQT', 56, 124],
      ['SOF0', 125, 143],
      ['DHT', 144, 183],
      ['SOS', 184, 197],
      ['EOI', 205, 206],
    ]);
    expect([data.width, data.height, data.precision]).toEqual([1, 1, 8]);
    expect(data.components).toEqual([
      { id: 1, horizontalSampling: 1, verticalSampling: 1, quantizationTable: 0 },
      { id: 2, horizontalSampling: 1, verticalSampling: 1, quantizationTable: 0 },
      { id: 3, horizontalSampling: 1, verticalSampling: 1, quantizationTable: 0 },
    ]);
    expect(data.quantizationTables).toHaveLength(1);
    expect(data.quantizationTables[0]).toMatchObject({ id: 0, precision: 8, valuesStart: 61 });
    expect(data.quantizationTables[0].values).toEqual(new Array<number>(64).fill(16));
    expect(data.hasExif).toBe(true);
    expect(data.hasGps).toBe(false);
    expect(parsed.regions.every((region) => region.start >= 0 && region.end < bytes.length && region.start <= region.end)).toBe(true);
    expect(parsed.diagnostics).toHaveLength(0);
  });

  it('reports GPS privacy, invalid DQT coefficients, and trailing polyglot bytes', () => {
    const parsed = parseJpeg(buildJpegForensicSample());
    const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);

    expect(codes).toContain('EXIF_GPS_PRIVACY');
    expect(codes).toContain('ZERO_DQT_VALUE');
    expect(codes).toContain('TRAILING_DATA');
    expect((parsed.data as { hasGps: boolean }).hasGps).toBe(true);
  });

  it('never throws for empty or truncated buffers', () => {
    const bytes = buildJpegSample();
    for (let length = 0; length <= bytes.length; length++) {
      expect(() => parseJpeg(bytes.subarray(0, length))).not.toThrow();
    }
    expect(() => parseJpeg(new Uint8Array())).not.toThrow();
  });
});
