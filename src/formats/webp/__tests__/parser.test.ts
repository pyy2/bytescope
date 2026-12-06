import { describe, expect, it } from 'vitest';
import { detectWebp, parseWebp, type WebpParsedData } from '../parser';
import { buildCanonicalWebpSample, buildForensicWebpSample } from '../sample';

describe('WebP format detection', () => {
  it('recognizes RIFF files with the WEBP form type', () => {
    const bytes = buildCanonicalWebpSample();
    expect(detectWebp(bytes)).toBe(true);
    expect(detectWebp(new Uint8Array([0x52, 0x49, 0x46, 0x46]))).toBe(false);
    expect(detectWebp(new Uint8Array(), 'image.WEBP')).toBe(true);
    expect(detectWebp(new Uint8Array(), 'image.png')).toBe(false);
  });
});

describe('WebP parser', () => {
  it('decodes the canonical VP8 specimen and exact chunk offsets', () => {
    const bytes = buildCanonicalWebpSample();
    const parsed = parseWebp(bytes);
    const data = parsed.data as WebpParsedData;
    const header = parsed.regions.find((region) => region.id === 'webp-header');
    const image = parsed.regions.find((region) => region.id === 'chunk-0-VP8 ');
    const imageFields = image?.fields ?? [];

    expect(bytes.length).toBe(42);
    expect(header).toMatchObject({ start: 0, end: 11 });
    expect(image).toMatchObject({ start: 12, end: 41 });
    expect(imageFields).toContainEqual({ key: 'FourCC', value: 'VP8 ', offset: 12, length: 4 });
    expect(imageFields).toContainEqual({ key: 'Payload size', value: '22 bytes', offset: 16, length: 4 });
    expect(imageFields).toContainEqual({ key: 'Available payload', value: '22 bytes', offset: 20, length: 22 });
    expect(imageFields).toContainEqual({ key: 'Decoded', value: '1 × 1' });
    expect(data).toMatchObject({
      codec: 'lossy',
      canvasWidth: 1,
      canvasHeight: 1,
      losslessBytes: 0,
      lossyBytes: 30,
    });
    expect(parsed.diagnostics).toHaveLength(0);
  });

  it('reports RIFF size and mixed-codec forensic findings', () => {
    const parsed = parseWebp(buildForensicWebpSample());
    const data = parsed.data as WebpParsedData;
    const codes = parsed.diagnostics.map((diagnostic) => diagnostic.code);

    expect(codes).toContain('RIFF_SIZE_EXCEEDS_FILE');
    expect(codes).toContain('MIXED_IMAGE_CODECS');
    expect(data.codec).toBe('mixed');
    expect(data.canvasWidth).toBe(320);
    expect(data.canvasHeight).toBe(200);
    expect(data.metadataBytes).toBeGreaterThan(data.lossyBytes);
    expect(data.animationBytes).toBeGreaterThan(0);
    expect(parsed.diagnostics.every((diagnostic) =>
      diagnostic.start !== undefined
      && diagnostic.end !== undefined
      && diagnostic.start >= 0
      && diagnostic.end < buildForensicWebpSample().length
    )).toBe(true);
  });

  it('never throws for empty or truncated prefixes of either specimen', () => {
    const specimens = [buildCanonicalWebpSample(), buildForensicWebpSample()];
    for (const specimen of specimens) {
      for (let length = 0; length <= specimen.length; length += 1) {
        expect(() => parseWebp(specimen.slice(0, length))).not.toThrow();
      }
    }
  });
});
