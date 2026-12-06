import { createElement } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import { detectFlac, parseFlac, type FlacData } from '../parser';
import { flacSamples } from '../sample';

const clean = flacSamples[0].build;
const damaged = flacSamples[1].build;
const bytesOf = (hex: string) => Uint8Array.from(hex.trim().split(/\s+/), b => parseInt(b, 16));

function streamWithFrames(audio: Uint8Array) {
  const stream = new Uint8Array(42 + audio.length);
  stream.set(clean().subarray(0, 42));
  stream[4] |= 128;
  stream.set(audio, 42);
  return stream;
}

describe('native FLAC', () => {
  it('requires the complete, case-sensitive marker regardless of extension', () => {
    expect(format.id).toBe('flac');
    expect(format.extensions).toEqual(['flac']);
    expect(format.detect(clean(), 'unknown.bin')).toBe(true);
    expect(detectFlac(bytesOf('66 4c 61 43'))).toBe(true);
    for (const hex of ['66 4c 61', '46 4c 41 43', '4f 67 67 53', '89 50 4e 47', '00 61 73 6d']) {
      expect(detectFlac(bytesOf(hex), 'forged.flac')).toBe(false);
    }
  });

  it('maps metadata and audio using inclusive offsets relative to the supplied view', () => {
    const padded = new Uint8Array(339);
    padded.set(clean(), 7);
    const result = parseFlac(padded.subarray(7, 333));
    expect(result.diagnostics).toEqual([]);
    expect(result.regions.map(r => [r.name, r.start, r.end])).toEqual([
      ['fLaC', 0, 3], ['STREAMINFO', 4, 41], ['VORBIS_COMMENT', 42, 110],
      ['SEEKTABLE', 111, 150], ['PICTURE', 151, 303], ['Audio frames', 304, 325],
    ]);
    const data = result.data as FlacData;
    expect(data.streamInfo).toMatchObject({
      sampleRate: 44100, bitDepth: 16, channels: 1, totalSamples: 384,
      md5: '49b6dc6b45b5e2f167945d06b74703ac',
    });
    const fields = result.regions.flatMap(r => r.fields ?? []);
    const expected = [
      ['Minimum frame bytes', '11', 12, 3], ['Sample rate', '44100', 18, 3],
      ['Channels', '1', 20, 1], ['Bits per sample', '16', 20, 2], ['Total samples', '384', 21, 5],
      ['PCM MD5', data.streamInfo!.md5, 26, 16], ['Vendor', 'ByteScope', 50, 9],
      ['Tag 1', 'TITLE=Calibration pulse', 67, 23], ['Tag 2', 'ARTIST=Signal lab', 94, 17],
      ['Relative byte offset', '11', 141, 8], ['Picture type', '3', 155, 4],
      ['Media type', 'image/png', 163, 9], ['Description', 'Pulse', 176, 5], ['Width', '8', 181, 4],
      ['Height', '8', 185, 4], ['Color depth', '24', 189, 4], ['Picture data', '103 bytes', 201, 103],
    ];
    expect(fields.map(f => [f.key, f.value, f.offset, f.length])).toEqual(expect.arrayContaining(expected));
    expect(data.seekPoints.map(p => [p.sample, p.relativeOffset, p.samples])).toEqual([[0n, 0n, 192], [192n, 11n, 192]]);
    expect(data.frames.map(f => [f.number, f.region.start, f.region.end, f.storedCrc, f.computedCrc])).toEqual([
      [0, 304, 309, 0xba, 0xba], [1, 315, 320, 0xbd, 0xbd],
    ]);
    expect(result.bloat.reduce((sum, s) => sum + s.bytes, 0)).toBe(326);
  });

  it('locates the damaged CRC byte and stale 64-bit seek offset and recovers the second header', () => {
    const result = parseFlac(damaged());
    expect(result.diagnostics.map(d => [d.code, d.start, d.end])).toEqual([
      ['SEEK_OFFSET', 141, 148], ['FRAME_CRC8', 309, 309],
    ]);
    expect((result.data as FlacData).frames.map(f => [f.storedCrc, f.computedCrc])).toEqual([
      [0xbb, 0xba], [0xbd, 0xbd],
    ]);
  });

  it('recognizes a later damaged header without a seek table', () => {
    const bytes = streamWithFrames(clean().subarray(304));
    bytes[58] ^= 1;
    expect(parseFlac(bytes).diagnostics).toContainEqual(expect.objectContaining({ code: 'FRAME_CRC8', start: 58 }));
  });

  it('decodes extended numbers and includes optional size and rate bytes in CRC coverage', () => {
    const bytes = streamWithFrames(bytesOf('ff f9 7e ae fe 83 80 80 80 80 80 00 bf 11 3a 68 00 04 00 ab cd'));
    const frame = (parseFlac(bytes).data as FlacData).frames[0];
    expect(frame).toMatchObject({ number: 3221225472, variable: true, storedCrc: 0x68, computedCrc: 0x68 });
    expect(frame.region.fields).toEqual(expect.arrayContaining([
      { key: 'Block size', value: '192', offset: 53, length: 2 },
      { key: 'Sample rate', value: '44100', offset: 55, length: 2 },
      { key: 'Channel assignment', value: 'Mid/side', offset: 45, length: 1 },
      { key: 'Bits per sample', value: '32', offset: 45, length: 1 },
    ]));
  });

  it('preserves wide sample counts, seek offsets and placeholders', () => {
    const bytes = clean();
    bytes[21] |= 15;
    bytes.fill(255, 123, 131);
    bytes.fill(255, 133, 141);
    const result = parseFlac(bytes);
    const data = result.data as FlacData;
    expect(data.streamInfo?.totalSamples).toBe(15 * 2 ** 32 + 384);
    expect(data.seekPoints).toHaveLength(1);
    expect(data.seekPoints[0].relativeOffset).toBe(0xffffffffffffffffn);
    expect(result.diagnostics.map(d => d.code)).toEqual(['SEEK_OFFSET']);
  });

  it('keeps corrupt little- and big-endian fields inside their own metadata blocks', () => {
    for (const offset of [46, 59, 63, 159, 172, 197]) {
      const bytes = clean();
      bytes.fill(255, offset, offset + 4);
      const result = parseFlac(bytes);
      const bad = result.diagnostics.find(d => d.code === 'FIELD_OVERRUN');
      expect(bad).toBeDefined();
      expect(bad!.end).toBeLessThanOrEqual(offset < 111 ? 110 : 303);
      expect((result.data as FlacData).frames).toHaveLength(2);
    }
  });

  it('rejects reserved frame fields and malformed coded numbers', () => {
    for (const header of ['ff f8 09 08 00', 'ff f8 19 f8 00', 'ff f8 19 09 00',
      'ff f8 19 08 80', 'ff f8 19 08 c0 80', 'ff f8 19 08 fe', 'ff f9 19 08 c2 00']) {
      const result = parseFlac(streamWithFrames(bytesOf(header)));
      expect(result.diagnostics.map(d => d.code)).toContain('FRAME_HEADER');
      expect((result.data as FlacData).frames).toHaveLength(0);
    }
  });

  it('reports a frame cut short after a complete header', () => {
    expect(parseFlac(clean().subarray(0, 325)).diagnostics).toContainEqual(
      expect.objectContaining({ code: 'SHORT_FRAME', start: 315, end: 324 }),
    );
  });

  it('bounds the header preview while preserving the full audio byte range', () => {
    const frame = clean().subarray(304, 315);
    const audio = new Uint8Array(513 * frame.length);
    for (let i = 0; i < 513; i++) audio.set(frame, i * frame.length);
    const parsed = parseFlac(streamWithFrames(audio));
    expect((parsed.data as FlacData).frames).toHaveLength(512);
    expect(parsed.regions.at(-1)?.end).toBe(41 + audio.length);
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'FRAME_SCAN_LIMIT', severity: 'info', start: 42 + 511 * frame.length + 6,
    }));
  });

  it('handles every fixture prefix down to the empty buffer with bounded fields and diagnostics', () => {
    for (const fixture of flacSamples) {
      const bytes = fixture.build();
      for (let size = 0; size <= bytes.length; size++) {
        const result = parseFlac(bytes.subarray(0, size));
        const regions = flattenRegions(result.regions);
        const validRegions = regions.every(r => r.start >= 0 && r.start <= r.end && r.end < size
          && (r.fields ?? []).every(f => f.offset! >= r.start && f.length! > 0 && f.offset! + f.length! - 1 <= r.end));
        expect(validRegions).toBe(true);
        expect(result.diagnostics.every(d => size
          ? d.start! >= 0 && d.end! >= d.start! && d.end! < size
          : d.start === undefined && d.end === undefined)).toBe(true);
      }
    }
  });
});

describe('FLAC lens selection', () => {
  afterEach(cleanup);

  it('navigates from a seek point to its frame and highlights a checksum selected in the hex view', () => {
    const bytes = damaged();
    const parsed = parseFlac(bytes);
    const onSelect = vi.fn();
    const props = { bytes, parsed, onSelect, selection: { regionId: 'block-111', activeBytes: [141], hoverByte: null } };
    const { rerender } = render(createElement(format.Lens, props));
    fireEvent.click(screen.getByRole('button', { name: /Sample 0 →/ }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'header-304', activeBytes: [304] });
    rerender(createElement(format.Lens, {
      ...props, selection: { ...props.selection, regionId: 'header-304', activeBytes: [309] },
    }));
    const inspector = within(screen.getByRole('region', { name: 'Frame header inspector' }));
    expect(inspector.getByRole('button', { name: 'Header byte 0x0135: BB' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(inspector.getByRole('button', { name: 'Next header' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'header-315', activeBytes: [315] });
  });
});
