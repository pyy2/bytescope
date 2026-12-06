import type { BloatSlice, ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export interface WavChunk {
  id: string;
  start: number;
  end: number;
  dataStart: number;
  declaredSize: number;
  dataLength: number;
}

export interface WavFormatInfo {
  formatTag: number;
  formatName: string;
  channels: number;
  sampleRate: number;
  byteRate: number;
  blockAlign: number;
  bitsPerSample: number;
  validBitsPerSample: number;
  channelMask: number;
}

export interface WavListEntry {
  chunkId: string;
  value: string;
  start: number;
  end: number;
}

export interface WavWavePoint {
  frameStart: number;
  frameEnd: number;
  start: number;
  end: number;
  channels: Array<{ min: number; max: number; mean: number }>;
}

export interface WavParsedData {
  riffSize: number;
  riffEnd: number;
  chunks: WavChunk[];
  format: WavFormatInfo | null;
  listEntries: WavListEntry[];
  dataBytes: number;
  frameCount: number;
  wavePoints: WavWavePoint[];
  decodedEncoding: string;
}

const FORMAT_NAMES: Record<number, string> = {
  1: 'PCM',
  3: 'IEEE float',
  6: 'A-law',
  7: 'μ-law',
  0xfffe: 'Extensible',
};

const CHUNK_COLORS: Record<string, ColorIndex> = {
  fmt: 2,
  data: 5,
  LIST: 6,
  fact: 3,
};

function readU16(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint16(offset, true);
}

function readU32(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(offset, true);
}

function readId(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

function pushDiagnostic(
  diagnostics: FormatDiagnostic[],
  severity: FormatDiagnostic['severity'],
  code: string,
  message: string,
  start: number,
  end: number,
): void {
  diagnostics.push({ severity, code, message, start, end: Math.max(start, end) });
}

function emptyData(): WavParsedData {
  return {
    riffSize: 0,
    riffEnd: 0,
    chunks: [],
    format: null,
    listEntries: [],
    dataBytes: 0,
    frameCount: 0,
    wavePoints: [],
    decodedEncoding: 'unavailable',
  };
}

function readFormat(
  bytes: Uint8Array,
  chunk: WavChunk,
  diagnostics: FormatDiagnostic[],
): WavFormatInfo | null {
  if (chunk.dataLength < 16) {
    pushDiagnostic(
      diagnostics,
      'error',
      'TRUNCATED_FMT',
      `fmt chunk has ${chunk.dataLength} of the required 16 format bytes.`,
      chunk.start,
      chunk.end,
    );
    return null;
  }

  const start = chunk.dataStart;
  const formatTag = readU16(bytes, start);
  const channels = readU16(bytes, start + 2);
  const sampleRate = readU32(bytes, start + 4);
  const byteRate = readU32(bytes, start + 8);
  const blockAlign = readU16(bytes, start + 12);
  const bitsPerSample = readU16(bytes, start + 14);
  let effectiveTag = formatTag;
  let validBitsPerSample = bitsPerSample;
  let channelMask = 0;

  if (formatTag === 0xfffe && chunk.dataLength >= 40) {
    validBitsPerSample = readU16(bytes, start + 18);
    channelMask = readU32(bytes, start + 20);
    effectiveTag = readU16(bytes, start + 24);
  } else if (formatTag === 0xfffe) {
    pushDiagnostic(
      diagnostics,
      'warning',
      'TRUNCATED_EXTENSIBLE_FMT',
      'WAVE_FORMAT_EXTENSIBLE fmt chunk is missing its full subtype and channel metadata.',
      chunk.start,
      chunk.end,
    );
  }

  const formatName = FORMAT_NAMES[effectiveTag] ?? `Unknown (${effectiveTag})`;
  const result: WavFormatInfo = {
    formatTag: effectiveTag,
    formatName,
    channels,
    sampleRate,
    byteRate,
    blockAlign,
    bitsPerSample,
    validBitsPerSample,
    channelMask,
  };

  if (channels === 0) {
    pushDiagnostic(diagnostics, 'error', 'INVALID_CHANNEL_COUNT', 'fmt declares zero audio channels.', start + 2, start + 3);
  }
  if (sampleRate === 0) {
    pushDiagnostic(diagnostics, 'error', 'INVALID_SAMPLE_RATE', 'fmt declares a zero sample rate.', start + 4, start + 7);
  }
  if (blockAlign === 0) {
    pushDiagnostic(diagnostics, 'error', 'INVALID_BLOCK_ALIGN', 'fmt declares a zero block alignment.', start + 12, start + 13);
  } else if (channels > 0 && bitsPerSample > 0) {
    const minimumAlign = channels * Math.ceil(bitsPerSample / 8);
    if (blockAlign < minimumAlign) {
      pushDiagnostic(
        diagnostics,
        'error',
        'INVALID_BLOCK_ALIGN',
        `Block alignment is ${blockAlign} bytes; ${minimumAlign} are needed for ${channels} channel(s).`,
        start + 12,
        start + 13,
      );
    }
    const expectedByteRate = sampleRate * blockAlign;
    if (byteRate !== expectedByteRate) {
      pushDiagnostic(
        diagnostics,
        'warning',
        'BYTE_RATE_MISMATCH',
        `Byte rate is ${byteRate}; sample rate × block alignment is ${expectedByteRate}.`,
        start + 8,
        start + 11,
      );
    }
  }

  return result;
}

function parseListChunk(bytes: Uint8Array, chunk: WavChunk): WavListEntry[] {
  const entries: WavListEntry[] = [];
  const limit = chunk.dataStart + chunk.dataLength;
  if (chunk.dataLength < 4 || readId(bytes, chunk.dataStart) !== 'INFO') return entries;

  let position = chunk.dataStart + 4;
  while (position + 8 <= limit) {
    const entryStart = position;
    const chunkId = readId(bytes, position);
    const size = readU32(bytes, position + 4);
    const valueStart = position + 8;
    const valueLength = Math.min(size, Math.max(0, limit - valueStart));
    const valueEndExclusive = valueStart + valueLength;
    const raw = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(valueStart, valueEndExclusive));
    entries.push({
      chunkId,
      value: raw.replace(/[\0\s]+$/g, ''),
      start: entryStart,
      end: Math.max(entryStart + 7, valueEndExclusive - 1),
    });
    if (valueLength < size) break;
    const paddedSize = size + (size % 2);
    if (paddedSize > limit - valueStart) break;
    position = valueStart + paddedSize;
  }
  return entries;
}

function decodeSample(
  bytes: Uint8Array,
  offset: number,
  format: WavFormatInfo,
  bytesPerSample: number,
): number | null {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (format.formatTag === 1) {
    switch (format.bitsPerSample) {
      case 8:
        return (bytes[offset] - 128) / 128;
      case 16:
        return view.getInt16(offset, true) / 32768;
      case 24: {
        let value = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
        if (value & 0x800000) value |= 0xff000000;
        return value / 8388608;
      }
      case 32:
        return view.getInt32(offset, true) / 2147483648;
      default:
        return null;
    }
  }
  if (format.formatTag === 3) {
    if (format.bitsPerSample === 32 && bytesPerSample >= 4) return view.getFloat32(offset, true);
    if (format.bitsPerSample === 64 && bytesPerSample >= 8) return view.getFloat64(offset, true);
  }
  return null;
}

function buildWaveform(
  bytes: Uint8Array,
  chunk: WavChunk,
  format: WavFormatInfo | null,
): { frameCount: number; points: WavWavePoint[]; encoding: string } {
  if (!format || format.blockAlign <= 0 || format.channels <= 0) {
    return { frameCount: 0, points: [], encoding: 'unavailable' };
  }

  const frameCount = Math.floor(chunk.dataLength / format.blockAlign);
  const bytesPerSample = Math.ceil(format.bitsPerSample / 8);
  const supported = format.formatTag === 1 && [8, 16, 24, 32].includes(format.bitsPerSample)
    || format.formatTag === 3 && [32, 64].includes(format.bitsPerSample);
  if (!supported || bytesPerSample <= 0 || format.blockAlign < format.channels * bytesPerSample) {
    return { frameCount, points: [], encoding: `${format.formatName} ${format.bitsPerSample}-bit (waveform decode unavailable)` };
  }

  const channelCount = Math.min(format.channels, 32);
  const pointCount = Math.min(512, frameCount);
  const points: WavWavePoint[] = [];
  const maxSamplesPerPoint = 64;

  for (let pointIndex = 0; pointIndex < pointCount; pointIndex++) {
    const frameStart = Math.floor((pointIndex * frameCount) / pointCount);
    const frameEnd = Math.max(frameStart, Math.floor(((pointIndex + 1) * frameCount) / pointCount) - 1);
    const span = frameEnd - frameStart + 1;
    const sampleCount = Math.min(span, maxSamplesPerPoint);
    const channelStats = Array.from({ length: channelCount }, () => ({ min: 1, max: -1, sum: 0, count: 0 }));

    for (let sampleIndex = 0; sampleIndex < sampleCount; sampleIndex++) {
      const frame = frameStart + Math.floor((sampleIndex * span) / sampleCount);
      for (let channel = 0; channel < channelCount; channel++) {
        const offset = chunk.dataStart + frame * format.blockAlign + channel * bytesPerSample;
        const value = decodeSample(bytes, offset, format, bytesPerSample);
        if (value === null || !Number.isFinite(value)) continue;
        const normalized = Math.max(-1, Math.min(1, value));
        const stats = channelStats[channel];
        stats.min = Math.min(stats.min, normalized);
        stats.max = Math.max(stats.max, normalized);
        stats.sum += normalized;
        stats.count++;
      }
    }

    const channels = channelStats.map((stats) => ({
      min: stats.count ? stats.min : 0,
      max: stats.count ? stats.max : 0,
      mean: stats.count ? stats.sum / stats.count : 0,
    }));
    const start = chunk.dataStart + frameStart * format.blockAlign;
    const end = Math.min(chunk.dataStart + chunk.dataLength - 1, chunk.dataStart + (frameEnd + 1) * format.blockAlign - 1);
    points.push({ frameStart, frameEnd, start, end, channels });
  }

  return {
    frameCount,
    points,
    encoding: `${format.formatName} ${format.bitsPerSample}-bit`,
  };
}

export function detectWav(bytes: Uint8Array, fileName?: string): boolean {
  const hasMagic = bytes.length >= 12
    && readId(bytes, 0) === 'RIFF'
    && readId(bytes, 8) === 'WAVE';
  return hasMagic || Boolean(fileName && /\.wav$/i.test(fileName));
}

export function parseWav(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const data = emptyData();

  if (bytes.length < 12 || readId(bytes, 0) !== 'RIFF' || readId(bytes, 8) !== 'WAVE') {
    if (bytes.length > 0) {
      regions.push({
        id: 'wav-header',
        name: 'Partial RIFF/WAVE header',
        start: 0,
        end: Math.min(bytes.length - 1, 11),
        colorIndex: 1,
        category: 'header',
        summary: 'The RIFF/WAVE signature or 12-byte header is incomplete.',
      });
    }
    pushDiagnostic(
      diagnostics,
      'error',
      'BAD_RIFF_WAVE_HEADER',
      'Expected a 12-byte RIFF....WAVE header.',
      0,
      Math.max(0, Math.min(bytes.length - 1, 11)),
    );
    return {
      formatId: 'wav',
      formatName: 'WAV Audio',
      summary: 'Invalid or truncated RIFF/WAVE header.',
      regions,
      diagnostics,
      bloat,
      data,
    };
  }

  data.riffSize = readU32(bytes, 4);
  data.riffEnd = 8 + data.riffSize;
  regions.push({
    id: 'wav-header',
    name: 'RIFF / WAVE header',
    start: 0,
    end: 11,
    colorIndex: 1,
    category: 'header',
    summary: `RIFF container declares ${data.riffSize} bytes after the size field.`,
    fields: [
      { key: 'Container', value: 'RIFF', offset: 0, length: 4 },
      { key: 'Declared size', value: `${data.riffSize} bytes`, offset: 4, length: 4 },
      { key: 'Form type', value: 'WAVE', offset: 8, length: 4 },
    ],
  });
  bloat.push({ label: 'RIFF header', bytes: 12, colorIndex: 1, regionId: 'wav-header' });

  if (data.riffSize < 4) {
    pushDiagnostic(
      diagnostics,
      'error',
      'INVALID_RIFF_SIZE',
      'RIFF size must include the four-byte WAVE form type.',
      4,
      7,
    );
  }

  if (data.riffEnd > bytes.length) {
    pushDiagnostic(
      diagnostics,
      'error',
      'TRUNCATED_RIFF',
      `RIFF declares ${data.riffSize} bytes after its size field; only ${bytes.length - 8} are available.`,
      4,
      bytes.length - 1,
    );
  } else if (data.riffEnd < bytes.length) {
    pushDiagnostic(
      diagnostics,
      'warning',
      'TRAILING_POLYGLOT',
      `${bytes.length - data.riffEnd} bytes follow the declared RIFF container.`,
      data.riffEnd,
      bytes.length - 1,
    );
  }

  const containerEnd = Math.min(bytes.length, data.riffEnd);
  let position = 12;
  let chunkIndex = 0;
  let formatChunk: WavChunk | null = null;
  let firstDataChunk: WavChunk | null = null;

  while (position < containerEnd && chunkIndex < 4096) {
    const remaining = containerEnd - position;
    if (remaining < 8) {
      pushDiagnostic(
        diagnostics,
        'error',
        'TRUNCATED_CHUNK_HEADER',
        `Only ${remaining} byte(s) remain for a RIFF chunk header.`,
        position,
        containerEnd - 1,
      );
      regions.push({
        id: `wav-tail-${chunkIndex}`,
        name: 'Incomplete chunk header',
        start: position,
        end: containerEnd - 1,
        colorIndex: 7,
        category: 'trailer',
        summary: 'Trailing bytes are too short to contain a chunk header.',
      });
      break;
    }

    const start = position;
    const id = readId(bytes, start);
    const declaredSize = readU32(bytes, start + 4);
    const dataStart = start + 8;
    const dataLength = Math.min(declaredSize, Math.max(0, containerEnd - dataStart));
    const payloadEnd = dataStart + dataLength;
    const hasFullPayload = dataLength === declaredSize;
    const padAvailable = hasFullPayload && (declaredSize % 2 === 1) && payloadEnd < containerEnd;
    const end = Math.max(start + 7, padAvailable ? payloadEnd : payloadEnd - 1);
    const chunk: WavChunk = { id, start, end, dataStart, declaredSize, dataLength };
    data.chunks.push(chunk);

    const colorIndex = CHUNK_COLORS[id] ?? 7;
    const category: ByteRegion['category'] = id === 'data' ? 'payload' : id === 'JUNK' ? 'padding' : 'metadata';
    const fields = [
      { key: 'Chunk ID', value: id, offset: start, length: 4 },
      { key: 'Declared size', value: `${declaredSize} bytes`, offset: start + 4, length: 4 },
      { key: 'Payload', value: `${dataLength} available bytes`, offset: dataStart, length: dataLength },
    ];
    regions.push({
      id: `wav-chunk-${chunkIndex}`,
      name: id === 'fmt ' ? 'fmt (audio format)' : `${id} chunk`,
      start,
      end,
      colorIndex,
      category,
      summary: `${id} chunk: ${dataLength}/${declaredSize} payload bytes at ${hexOffset(start, 4)}.`,
      fields,
    });
    bloat.push({ label: id, bytes: end - start + 1, colorIndex, regionId: `wav-chunk-${chunkIndex}` });

    if (!hasFullPayload) {
      pushDiagnostic(
        diagnostics,
        'error',
        'TRUNCATED_CHUNK',
        `${id} declares ${declaredSize} payload bytes but only ${dataLength} remain inside RIFF.`,
        start,
        containerEnd - 1,
      );
    }
    if (id === 'fmt ') {
      if (formatChunk) {
        pushDiagnostic(diagnostics, 'warning', 'DUPLICATE_FMT', 'Multiple fmt chunks are present; the first one is used.', start, end);
      } else {
        formatChunk = chunk;
      }
    } else if (id === 'data' && !firstDataChunk) {
      firstDataChunk = chunk;
    } else if (id === 'LIST') {
      data.listEntries.push(...parseListChunk(bytes, chunk));
    }

    if (!hasFullPayload) break;
    const paddedSize = declaredSize + (declaredSize % 2);
    if (paddedSize > containerEnd - dataStart) {
      if (declaredSize % 2 === 1) {
        pushDiagnostic(
          diagnostics,
          'warning',
          'MISSING_CHUNK_PADDING',
          `${id} has an odd-sized payload but its pad byte is missing.`,
          start,
          end,
        );
      }
      position = dataStart + declaredSize;
      break;
    }
    position = dataStart + paddedSize;
    chunkIndex++;
  }

  if (chunkIndex >= 4096 && position < containerEnd) {
    pushDiagnostic(diagnostics, 'warning', 'CHUNK_LIMIT', 'Stopped after 4096 RIFF chunks to bound parsing work.', position, containerEnd - 1);
  }

  if (!formatChunk) {
    const at = Math.min(12, bytes.length - 1);
    pushDiagnostic(diagnostics, 'error', 'MISSING_FMT', 'WAVE file has no fmt chunk.', at, Math.min(bytes.length - 1, Math.max(at, 19)));
  } else {
    data.format = readFormat(bytes, formatChunk, diagnostics);
    const formatRegion = regions.find((region) => region.id === `wav-chunk-${data.chunks.indexOf(formatChunk)}`);
    if (formatRegion && data.format) {
      const fmt = data.format;
      formatRegion.fields = [
        ...(formatRegion.fields ?? []),
        { key: 'Encoding', value: `${fmt.formatName} (${fmt.formatTag})`, offset: formatChunk.dataStart, length: 2 },
        { key: 'Channels', value: String(fmt.channels), offset: formatChunk.dataStart + 2, length: 2 },
        { key: 'Sample rate', value: `${fmt.sampleRate} Hz`, offset: formatChunk.dataStart + 4, length: 4 },
        { key: 'Byte rate', value: `${fmt.byteRate} B/s`, offset: formatChunk.dataStart + 8, length: 4 },
        { key: 'Block align', value: `${fmt.blockAlign} bytes`, offset: formatChunk.dataStart + 12, length: 2 },
        { key: 'Bit depth', value: `${fmt.bitsPerSample} bits`, offset: formatChunk.dataStart + 14, length: 2 },
      ];
    }
  }

  if (!firstDataChunk) {
    const at = Math.min(12, bytes.length - 1);
    pushDiagnostic(diagnostics, 'error', 'MISSING_DATA', 'WAVE file has no data chunk.', at, Math.min(bytes.length - 1, Math.max(at, containerEnd - 1)));
  } else {
    data.dataBytes = firstDataChunk.dataLength;
    if (data.format?.blockAlign && data.dataBytes % data.format.blockAlign !== 0) {
      pushDiagnostic(
        diagnostics,
        'warning',
        'PARTIAL_AUDIO_FRAME',
        `${data.dataBytes % data.format.blockAlign} trailing data byte(s) do not complete an audio frame.`,
        firstDataChunk.dataStart + data.dataBytes - (data.dataBytes % data.format.blockAlign),
        firstDataChunk.dataStart + data.dataBytes - 1,
      );
    }
    const waveform = buildWaveform(bytes, firstDataChunk, data.format);
    data.frameCount = waveform.frameCount;
    data.wavePoints = waveform.points;
    data.decodedEncoding = waveform.encoding;
    if (data.format && !waveform.points.length && data.frameCount > 0) {
      pushDiagnostic(
        diagnostics,
        'warning',
        'UNSUPPORTED_SAMPLE_ENCODING',
        `${data.format.formatName} ${data.format.bitsPerSample}-bit samples are not decoded for the waveform.`,
        firstDataChunk.start,
        firstDataChunk.end,
      );
    }
  }

  const formatLabel = data.format
    ? `${data.format.sampleRate} Hz / ${data.format.channels} ch / ${data.format.bitsPerSample}-bit ${data.format.formatName}`
    : 'format unknown';
  return {
    formatId: 'wav',
    formatName: 'WAV Audio',
    summary: `${formatLabel}; ${data.chunks.length} chunks, ${data.frameCount} decoded frame(s).`,
    regions,
    diagnostics,
    bloat,
    data,
  };
}
