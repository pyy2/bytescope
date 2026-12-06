import type {
  BloatSlice,
  ByteRegion,
  ColorIndex,
  FormatDiagnostic,
  ParsedFile,
} from '../../core/types';

export type WebpEncoding = 'lossy' | 'lossless' | 'container' | 'metadata' | 'animation' | 'other';

export interface WebpChunk {
  fourcc: string;
  start: number;
  end: number;
  headerStart: number;
  payloadStart: number;
  payloadBytes: number;
  declaredPayloadBytes: number;
  encoding: WebpEncoding;
  regionId: string;
  details: string[];
}

export interface WebpParsedData {
  chunks: WebpChunk[];
  codec: 'lossy' | 'lossless' | 'mixed' | 'unknown';
  canvasWidth: number | null;
  canvasHeight: number | null;
  lossyBytes: number;
  losslessBytes: number;
  metadataBytes: number;
  animationBytes: number;
  declaredRiffBytes: number | null;
}

interface ChunkDescription {
  name: string;
  colorIndex: ColorIndex;
  encoding: WebpEncoding;
}

const CHUNK_DESCRIPTIONS: Record<string, ChunkDescription> = {
  'VP8 ': { name: 'VP8 lossy image', colorIndex: 5, encoding: 'lossy' },
  VP8L: { name: 'VP8L lossless image', colorIndex: 4, encoding: 'lossless' },
  VP8X: { name: 'VP8X extended header', colorIndex: 2, encoding: 'container' },
  ALPH: { name: 'ALPH alpha plane', colorIndex: 3, encoding: 'container' },
  ANIM: { name: 'ANIM animation control', colorIndex: 7, encoding: 'animation' },
  ANMF: { name: 'ANMF animation frame', colorIndex: 7, encoding: 'animation' },
  ICCP: { name: 'ICCP color profile', colorIndex: 6, encoding: 'metadata' },
  EXIF: { name: 'EXIF camera metadata', colorIndex: 6, encoding: 'metadata' },
  'XMP ': { name: 'XMP metadata', colorIndex: 6, encoding: 'metadata' },
};

function readFourCC(bytes: Uint8Array, offset: number): string {
  return String.fromCharCode(
    bytes[offset],
    bytes[offset + 1],
    bytes[offset + 2],
    bytes[offset + 3],
  );
}

function readUint24LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
}

function encodingFor(fourcc: string): ChunkDescription {
  return CHUNK_DESCRIPTIONS[fourcc] ?? {
    name: `${fourcc} chunk`,
    colorIndex: 8,
    encoding: 'other',
  };
}

function addDiagnostic(
  diagnostics: FormatDiagnostic[],
  bytes: Uint8Array,
  diagnostic: Omit<FormatDiagnostic, 'start' | 'end'> & { start?: number; end?: number },
): void {
  const next: FormatDiagnostic = { ...diagnostic };
  if (bytes.length > 0 && diagnostic.start !== undefined) {
    next.start = Math.max(0, Math.min(bytes.length - 1, diagnostic.start));
    const requestedEnd = diagnostic.end ?? diagnostic.start;
    next.end = Math.max(next.start, Math.min(bytes.length - 1, requestedEnd));
  }
  diagnostics.push(next);
}

function makeField(key: string, value: string, offset: number, length?: number) {
  return { key, value, offset, ...(length === undefined ? {} : { length }) };
}

function buildChunkFields(
  bytes: Uint8Array,
  fourcc: string,
  chunkSize: number,
  payloadStart: number,
  availablePayload: number,
  details: string[],
  diagnostics: FormatDiagnostic[],
): void {
  if (fourcc === 'VP8L') {
    if (availablePayload < 1) return;
    if (bytes[payloadStart] !== 0x2f) {
      addDiagnostic(diagnostics, bytes, {
        severity: 'error',
        code: 'INVALID_VP8L_SIGNATURE',
        message: 'VP8L payload does not begin with the 0x2F lossless signature.',
        start: payloadStart,
        end: payloadStart,
      });
      details.push('Invalid VP8L signature');
      return;
    }
    details.push('Lossless bitstream');
    if (availablePayload >= 5) {
      const packed = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
        .getUint32(payloadStart + 1, true);
      const width = (packed & 0x3fff) + 1;
      const height = ((packed >>> 14) & 0x3fff) + 1;
      const alpha = ((packed >>> 28) & 1) !== 0;
      const version = (packed >>> 29) & 0x07;
      details.push(`${width} × ${height}${alpha ? ' · alpha' : ''}`);
      details.push(`version ${version}`);
      if (version !== 0) {
        addDiagnostic(diagnostics, bytes, {
          severity: 'warning',
          code: 'VP8L_RESERVED_VERSION',
          message: `VP8L version bits are ${version}; current WebP bitstreams use version 0.`,
          start: payloadStart + 4,
          end: payloadStart + 4,
        });
      }
    } else if (chunkSize >= 5) {
      details.push('Truncated VP8L image header');
    }
  }

  if (fourcc === 'VP8 ') {
    details.push('Lossy bitstream');
    if (availablePayload >= 10) {
      const hasFrameStartCode = bytes[payloadStart + 3] === 0x9d
        && bytes[payloadStart + 4] === 0x01
        && bytes[payloadStart + 5] === 0x2a;
      if (!hasFrameStartCode) {
        addDiagnostic(diagnostics, bytes, {
          severity: 'warning',
          code: 'INVALID_VP8_FRAME_START',
          message: 'VP8 frame header is missing the expected 9D 01 2A start code.',
          start: payloadStart + 3,
          end: payloadStart + 5,
        });
        details.push('Invalid frame start code');
      }
      const width = ((bytes[payloadStart + 7] & 0x3f) << 8) | bytes[payloadStart + 6];
      const height = ((bytes[payloadStart + 9] & 0x3f) << 8) | bytes[payloadStart + 8];
      details.push(`${width} × ${height}`);
    } else if (chunkSize >= 10) {
      details.push('Truncated VP8 frame header');
    }
  }

  if (fourcc === 'VP8X') {
    if (chunkSize !== 10) {
      addDiagnostic(diagnostics, bytes, {
        severity: 'warning',
        code: 'VP8X_BAD_HEADER_SIZE',
        message: `VP8X header declares ${chunkSize} bytes; the extended header is 10 bytes.`,
        start: payloadStart - 4,
        end: payloadStart - 1,
      });
    }
    if (availablePayload >= 1) {
      const flags = bytes[payloadStart];
      const enabled = [
        (flags & 0x20) !== 0 ? 'ICCP' : null,
        (flags & 0x10) !== 0 ? 'alpha' : null,
        (flags & 0x08) !== 0 ? 'EXIF' : null,
        (flags & 0x04) !== 0 ? 'XMP' : null,
        (flags & 0x02) !== 0 ? 'animation' : null,
      ].filter((value): value is string => value !== null);
      details.push(`Flags: ${enabled.length > 0 ? enabled.join(', ') : 'none'}`);
      if ((flags & 0xc1) !== 0) {
        addDiagnostic(diagnostics, bytes, {
          severity: 'warning',
          code: 'VP8X_RESERVED_FLAGS',
          message: 'VP8X reserved flag bits are non-zero.',
          start: payloadStart,
          end: payloadStart,
        });
      }
    }
    if (availablePayload >= 10) {
      const width = readUint24LE(bytes, payloadStart + 4) + 1;
      const height = readUint24LE(bytes, payloadStart + 7) + 1;
      details.push(`Canvas ${width} × ${height}`);
    }
  }

  if (fourcc === 'ANIM' && availablePayload >= 6) {
    const loopCount = bytes[payloadStart + 4] | (bytes[payloadStart + 5] << 8);
    details.push(loopCount === 0 ? 'Infinite loop' : `${loopCount} loop${loopCount === 1 ? '' : 's'}`);
  }

  if (fourcc === 'ANMF' && availablePayload >= 16) {
    const x = readUint24LE(bytes, payloadStart) * 2;
    const y = readUint24LE(bytes, payloadStart + 3) * 2;
    const width = readUint24LE(bytes, payloadStart + 6) + 1;
    const height = readUint24LE(bytes, payloadStart + 9) + 1;
    const duration = readUint24LE(bytes, payloadStart + 12);
    details.push(`Frame ${width} × ${height} at ${x}, ${y}`);
    details.push(`${duration} ms`);
  }
}

export function detectWebp(bytes: Uint8Array, fileName?: string): boolean {
  const hasSignature = bytes.length >= 12
    && readFourCC(bytes, 0) === 'RIFF'
    && readFourCC(bytes, 8) === 'WEBP';
  return hasSignature || Boolean(fileName && /\.webp$/i.test(fileName));
}

export function parseWebp(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const chunks: WebpChunk[] = [];
  let canvasWidth: number | null = null;
  let canvasHeight: number | null = null;
  let declaredRiffBytes: number | null = null;
  let hasExtendedCanvas = false;
  let lossyBytes = 0;
  let losslessBytes = 0;
  let metadataBytes = 0;
  let animationBytes = 0;
  let pos = 12;
  let parseEnd = bytes.length;

  if (bytes.length === 0) {
    addDiagnostic(diagnostics, bytes, {
      severity: 'error',
      code: 'TRUNCATED_WEBP_HEADER',
      message: 'WebP requires a 12-byte RIFF/WEBP header; found an empty buffer.',
    });
    return {
      formatId: 'webp',
      formatName: 'WebP Image',
      summary: 'Empty WebP buffer.',
      regions,
      diagnostics,
      bloat,
      data: {
        chunks,
        codec: 'unknown',
        canvasWidth,
        canvasHeight,
        lossyBytes,
        losslessBytes,
        metadataBytes,
        animationBytes,
        declaredRiffBytes,
      } satisfies WebpParsedData,
    };
  }

  if (bytes.length < 12) {
    regions.push({
      id: 'webp-header',
      name: 'Incomplete RIFF / WEBP header',
      start: 0,
      end: bytes.length - 1,
      colorIndex: 1,
      category: 'header',
      summary: `Only ${bytes.length} of the 12 header bytes are present.`,
    });
    addDiagnostic(diagnostics, bytes, {
      severity: 'error',
      code: 'TRUNCATED_WEBP_HEADER',
      message: `WebP requires a 12-byte RIFF/WEBP header; found ${bytes.length} bytes.`,
      start: 0,
      end: bytes.length - 1,
    });
    bloat.push({
      label: 'Incomplete WebP header',
      bytes: bytes.length,
      colorIndex: 1,
      regionId: 'webp-header',
    });
    return {
      formatId: 'webp',
      formatName: 'WebP Image',
      summary: 'Truncated WebP container header.',
      regions,
      diagnostics,
      bloat,
      data: {
        chunks,
        codec: 'unknown',
        canvasWidth,
        canvasHeight,
        lossyBytes,
        losslessBytes,
        metadataBytes,
        animationBytes,
        declaredRiffBytes,
      } satisfies WebpParsedData,
    };
  }

  const riffMagic = readFourCC(bytes, 0);
  const webpMagic = readFourCC(bytes, 8);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const riffSize = view.getUint32(4, true);
  declaredRiffBytes = riffSize + 8;
  regions.push({
    id: 'webp-header',
    name: 'RIFF / WEBP header',
    start: 0,
    end: 11,
    colorIndex: 1,
    category: 'header',
    summary: `RIFF container declares ${declaredRiffBytes} total bytes.`,
    fields: [
      makeField('Container', riffMagic, 0, 4),
      makeField('RIFF size', `${riffSize} bytes after offset 8`, 4, 4),
      makeField('Form type', webpMagic, 8, 4),
    ],
  });

  if (riffMagic !== 'RIFF') {
    addDiagnostic(diagnostics, bytes, {
      severity: 'error',
      code: 'INVALID_RIFF_MAGIC',
      message: `Expected RIFF at offset 0; found ${JSON.stringify(riffMagic)}.`,
      start: 0,
      end: 3,
    });
  }
  if (webpMagic !== 'WEBP') {
    addDiagnostic(diagnostics, bytes, {
      severity: 'error',
      code: 'INVALID_WEBP_FORM',
      message: `Expected WEBP form type at offset 8; found ${JSON.stringify(webpMagic)}.`,
      start: 8,
      end: 11,
    });
  }

  if (declaredRiffBytes < 12) {
    addDiagnostic(diagnostics, bytes, {
      severity: 'error',
      code: 'INVALID_RIFF_SIZE',
      message: `RIFF size ${riffSize} is too small to contain the WEBP form type.`,
      start: 4,
      end: 7,
    });
    parseEnd = bytes.length;
  } else {
    parseEnd = Math.min(bytes.length, declaredRiffBytes);
    if (declaredRiffBytes > bytes.length) {
      addDiagnostic(diagnostics, bytes, {
        severity: 'error',
        code: 'RIFF_SIZE_EXCEEDS_FILE',
        message: `RIFF declares ${declaredRiffBytes} total bytes, but the file contains ${bytes.length}.`,
        start: 4,
        end: 7,
      });
    } else if (declaredRiffBytes < bytes.length) {
      addDiagnostic(diagnostics, bytes, {
        severity: 'warning',
        code: 'TRAILING_DATA',
        message: `${bytes.length - declaredRiffBytes} bytes follow the declared RIFF container.`,
        start: declaredRiffBytes,
        end: bytes.length - 1,
      });
    }
  }

  let chunkIndex = 0;
  while (pos < parseEnd) {
    const remaining = parseEnd - pos;
    if (remaining < 8) {
      const id = `chunk-tail-${chunkIndex}`;
      regions.push({
        id,
        name: 'Incomplete chunk header',
        start: pos,
        end: parseEnd - 1,
        colorIndex: 8,
        category: 'trailer',
        summary: `${remaining} bytes remain; a RIFF chunk header requires 8.`,
      });
      addDiagnostic(diagnostics, bytes, {
        severity: 'error',
        code: 'TRUNCATED_CHUNK_HEADER',
        message: `Only ${remaining} bytes remain for a RIFF chunk header.`,
        start: pos,
        end: parseEnd - 1,
      });
      break;
    }

    const chunkStart = pos;
    const fourcc = readFourCC(bytes, pos);
    const chunkSize = view.getUint32(pos + 4, true);
    const payloadStart = pos + 8;
    const payloadEndExclusive = payloadStart + chunkSize;
    const paddedEndExclusive = payloadEndExclusive + (chunkSize & 1);
    const chunkEnd = Math.min(parseEnd - 1, paddedEndExclusive - 1);
    const availablePayload = Math.max(0, Math.min(chunkSize, parseEnd - payloadStart));
    const description = encodingFor(fourcc);
    const regionId = `chunk-${chunkIndex}-${fourcc}`;
    const details: string[] = [];
    const children: ByteRegion[] = [{
      id: `${regionId}-header`,
      name: 'Chunk header',
      start: chunkStart,
      end: chunkStart + 7,
      colorIndex: 8,
      category: 'metadata',
      summary: `${fourcc} identifier and ${chunkSize}-byte payload length.`,
      fields: [
        makeField('FourCC', fourcc, chunkStart, 4),
        makeField('Payload size', `${chunkSize} bytes`, chunkStart + 4, 4),
      ],
    }];

    if (availablePayload > 0) {
      children.push({
        id: `${regionId}-payload`,
        name: `${fourcc} payload`,
        start: payloadStart,
        end: payloadStart + availablePayload - 1,
        colorIndex: description.colorIndex,
        category: description.encoding === 'metadata' || description.encoding === 'container'
          ? 'metadata'
          : 'payload',
        summary: `${availablePayload} of ${chunkSize} declared payload bytes are available.`,
      });
    }

    if (chunkSize % 2 === 1 && payloadEndExclusive < parseEnd && availablePayload === chunkSize) {
      children.push({
        id: `${regionId}-padding`,
        name: 'RIFF pad byte',
        start: payloadEndExclusive,
        end: payloadEndExclusive,
        colorIndex: 8,
        category: 'padding',
        summary: 'Even-byte alignment after an odd-sized chunk payload.',
      });
    }

    buildChunkFields(bytes, fourcc, chunkSize, payloadStart, availablePayload, details, diagnostics);

    if (payloadEndExclusive > parseEnd) {
      addDiagnostic(diagnostics, bytes, {
        severity: 'error',
        code: 'TRUNCATED_CHUNK_PAYLOAD',
        message: `${fourcc} declares ${chunkSize} payload bytes, but only ${availablePayload} fit inside the RIFF container.`,
        start: chunkStart,
        end: parseEnd - 1,
      });
    } else if ((chunkSize & 1) === 1 && payloadEndExclusive === parseEnd) {
      addDiagnostic(diagnostics, bytes, {
        severity: 'error',
        code: 'MISSING_CHUNK_PADDING',
        message: `${fourcc} has an odd-sized payload and is missing its RIFF pad byte.`,
        start: payloadEndExclusive - 1,
        end: payloadEndExclusive - 1,
      });
    }

    if (!hasExtendedCanvas && fourcc === 'VP8L' && availablePayload >= 5 && bytes[payloadStart] === 0x2f) {
      const packed = view.getUint32(payloadStart + 1, true);
      canvasWidth = (packed & 0x3fff) + 1;
      canvasHeight = ((packed >>> 14) & 0x3fff) + 1;
    }
    if (!hasExtendedCanvas && fourcc === 'VP8 ' && availablePayload >= 10) {
      canvasWidth = ((bytes[payloadStart + 7] & 0x3f) << 8) | bytes[payloadStart + 6];
      canvasHeight = ((bytes[payloadStart + 9] & 0x3f) << 8) | bytes[payloadStart + 8];
    }
    if (fourcc === 'VP8X' && availablePayload >= 10) {
      canvasWidth = readUint24LE(bytes, payloadStart + 4) + 1;
      canvasHeight = readUint24LE(bytes, payloadStart + 7) + 1;
      hasExtendedCanvas = true;
    }

    const spanBytes = chunkEnd - chunkStart + 1;
    const chunk: WebpChunk = {
      fourcc,
      start: chunkStart,
      end: chunkEnd,
      headerStart: chunkStart,
      payloadStart,
      payloadBytes: availablePayload,
      declaredPayloadBytes: chunkSize,
      encoding: description.encoding,
      regionId,
      details,
    };
    chunks.push(chunk);
    regions.push({
      id: regionId,
      name: description.name,
      start: chunkStart,
      end: chunkEnd,
      colorIndex: description.colorIndex,
      category: description.encoding === 'metadata' || description.encoding === 'container'
        ? 'metadata'
        : description.encoding === 'animation' ? 'payload' : 'payload',
      summary: `${fourcc} payload: ${availablePayload} / ${chunkSize} bytes${details.length ? ` · ${details.join(' · ')}` : ''}.`,
      fields: [
        makeField('FourCC', fourcc, chunkStart, 4),
        makeField('Payload size', `${chunkSize} bytes`, chunkStart + 4, 4),
        makeField('Available payload', `${availablePayload} bytes`, payloadStart, availablePayload),
        ...details.map((detail) => ({ key: 'Decoded', value: detail })),
      ],
      children,
    });

    if (description.encoding === 'lossy') lossyBytes += spanBytes;
    if (description.encoding === 'lossless') losslessBytes += spanBytes;
    if (description.encoding === 'metadata') metadataBytes += spanBytes;
    if (description.encoding === 'animation') animationBytes += spanBytes;

    pos = chunkEnd + 1;
    chunkIndex += 1;
    if (payloadEndExclusive > parseEnd) break;
  }

  if (chunks.length > 0) {
    const firstImageCodec = chunks.find((chunk) => chunk.encoding === 'lossy' || chunk.encoding === 'lossless');
    const hasLossy = chunks.some((chunk) => chunk.encoding === 'lossy');
    const hasLossless = chunks.some((chunk) => chunk.encoding === 'lossless');
    if (hasLossy && hasLossless) {
      const secondCodec = chunks.find((chunk) => chunk.encoding === 'lossy' || chunk.encoding === 'lossless');
      const later = chunks.find((chunk) => chunk.encoding !== firstImageCodec?.encoding
        && (chunk.encoding === 'lossy' || chunk.encoding === 'lossless'));
      addDiagnostic(diagnostics, bytes, {
        severity: 'warning',
        code: 'MIXED_IMAGE_CODECS',
        message: 'Both VP8 lossy and VP8L lossless image chunks are present; inspect the RIFF structure for a polyglot or malformed container.',
        start: later?.start ?? secondCodec?.start,
        end: later?.end ?? secondCodec?.end,
      });
    }
    if (chunks.some((chunk) => chunk.fourcc === 'ALPH') && !hasLossy) {
      const alphaChunk = chunks.find((chunk) => chunk.fourcc === 'ALPH');
      addDiagnostic(diagnostics, bytes, {
        severity: 'warning',
        code: 'ALPHA_WITHOUT_VP8',
        message: 'ALPH is present without a VP8 lossy image chunk.',
        start: alphaChunk?.start,
        end: alphaChunk?.end,
      });
    }
  }

  const declaredTotalIsAvailable = declaredRiffBytes !== null
    && declaredRiffBytes >= 12
    && declaredRiffBytes <= bytes.length;
  if (declaredTotalIsAvailable && declaredRiffBytes! < bytes.length) {
    const tailStart = declaredRiffBytes!;
    const tailId = 'webp-trailing-data';
    regions.push({
      id: tailId,
      name: 'Trailing data',
      start: tailStart,
      end: bytes.length - 1,
      colorIndex: 8,
      category: 'trailer',
      summary: `${bytes.length - tailStart} bytes are outside the declared RIFF container.`,
    });
  }

  for (const region of regions) {
    const byteCount = region.end - region.start + 1;
    let label = region.name;
    let colorIndex = region.colorIndex;
    if (region.id === 'webp-header') label = 'RIFF / WEBP header';
    const chunk = chunks.find((candidate) => candidate.regionId === region.id);
    if (chunk) {
      const descriptor = encodingFor(chunk.fourcc);
      label = descriptor.encoding === 'lossy'
        ? 'Lossy image · VP8'
        : descriptor.encoding === 'lossless'
          ? 'Lossless image · VP8L'
          : descriptor.encoding === 'metadata'
            ? `Metadata · ${chunk.fourcc}`
            : descriptor.encoding === 'animation'
              ? `Animation · ${chunk.fourcc}`
              : descriptor.encoding === 'container'
                ? `${chunk.fourcc} container data`
                : `Other · ${chunk.fourcc}`;
      colorIndex = descriptor.colorIndex;
    }
    bloat.push({ label, bytes: byteCount, colorIndex, regionId: region.id });
  }

  const hasLossy = chunks.some((chunk) => chunk.encoding === 'lossy');
  const hasLossless = chunks.some((chunk) => chunk.encoding === 'lossless');
  const codec = hasLossy && hasLossless
    ? 'mixed'
    : hasLossy ? 'lossy' : hasLossless ? 'lossless' : 'unknown';
  const animationLabel = chunks.some((chunk) => chunk.encoding === 'animation') ? 'animated ' : '';
  const dimensions = canvasWidth !== null && canvasHeight !== null
    ? `${canvasWidth} × ${canvasHeight}`
    : 'unknown canvas';

  return {
    formatId: 'webp',
    formatName: 'WebP Image',
    summary: `${animationLabel}${codec} WebP · ${dimensions} · ${chunks.length} chunks · ${bytes.length} bytes.`,
    regions,
    diagnostics,
    bloat,
    data: {
      chunks,
      codec,
      canvasWidth,
      canvasHeight,
      lossyBytes,
      losslessBytes,
      metadataBytes,
      animationBytes,
      declaredRiffBytes,
    } satisfies WebpParsedData,
  };
}
