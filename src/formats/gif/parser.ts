import type { BloatSlice, ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';

export interface GifColor {
  index: number;
  red: number;
  green: number;
  blue: number;
  hex: string;
  start: number;
  end: number;
}

export interface GifFrame {
  index: number;
  descriptorStart: number;
  descriptorEnd: number;
  imageEnd: number;
  left: number;
  top: number;
  width: number;
  height: number;
  interlaced: boolean;
  localColorTable: boolean;
  delayCs: number | null;
  disposalMethod: number | null;
  transparentIndex: number | null;
  lzwMinCodeSize: number | null;
  lzwDataBytes: number;
  lzwSubBlocks: number;
}

export interface GifParsedData {
  version: string;
  width: number;
  height: number;
  packed: number;
  backgroundColorIndex: number;
  pixelAspectRatio: number;
  globalColorTable: GifColor[];
  globalColorTableRegionId: string | null;
  frames: GifFrame[];
  trailerOffset: number | null;
}

interface PendingControl {
  delayCs: number | null;
  disposalMethod: number | null;
  transparentIndex: number | null;
}

const GIF_NAME = 'GIF Animation';

function littleEndian16(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

function colorHex(red: number, green: number, blue: number): string {
  return `#${red.toString(16).padStart(2, '0')}${green.toString(16).padStart(2, '0')}${blue
    .toString(16)
    .padStart(2, '0')}`.toUpperCase();
}

export function detectGif(bytes: Uint8Array, fileName?: string): boolean {
  const hasMagic =
    bytes.length >= 6 &&
    bytes[0] === 0x47 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x38 &&
    (bytes[4] === 0x37 || bytes[4] === 0x39) &&
    bytes[5] === 0x61;

  return hasMagic || Boolean(fileName && /\.gif$/i.test(fileName));
}

export function parseGif(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const frames: GifFrame[] = [];
  const globalColorTable: GifColor[] = [];
  let globalColorTableRegionId: string | null = null;
  let trailerOffset: number | null = null;
  let width = 0;
  let height = 0;
  let packed = 0;
  let backgroundColorIndex = 0;
  let pixelAspectRatio = 0;
  let version = 'unknown';

  const addDiagnostic = (
    severity: FormatDiagnostic['severity'],
    code: string,
    message: string,
    start?: number,
    end?: number,
  ) => {
    diagnostics.push({ severity, code, message, start, end });
  };

  const addRegion = (region: ByteRegion) => {
    if (bytes.length > 0 && region.start >= 0 && region.end >= region.start && region.end < bytes.length) {
      regions.push(region);
    }
  };

  if (bytes.length < 6) {
    addDiagnostic(
      'error',
      'TRUNCATED_GIF_HEADER',
      `GIF signature and version require 6 bytes; found ${bytes.length}.`,
      bytes.length > 0 ? 0 : undefined,
      bytes.length > 0 ? bytes.length - 1 : undefined,
    );
    return {
      formatId: 'gif',
      formatName: GIF_NAME,
      summary: 'Truncated GIF header.',
      regions,
      diagnostics,
      bloat,
      data: {
        version,
        width,
        height,
        packed,
        backgroundColorIndex,
        pixelAspectRatio,
        globalColorTable,
        globalColorTableRegionId,
        frames,
        trailerOffset,
      } satisfies GifParsedData,
    };
  }

  version = String.fromCharCode(bytes[3], bytes[4], bytes[5]);
  addRegion({
    id: 'gif-header',
    name: 'GIF Signature & Version',
    start: 0,
    end: 5,
    colorIndex: 1,
    category: 'header',
    summary: `${version} signature identifies the GIF container.`,
    fields: [
      { key: 'Signature', value: 'GIF', offset: 0, length: 3 },
      { key: 'Version', value: version, offset: 3, length: 3 },
    ],
  });

  if (bytes.length < 13) {
    addDiagnostic(
      'error',
      'TRUNCATED_LOGICAL_SCREEN',
      `Logical Screen Descriptor requires 7 bytes after the header; found ${Math.max(0, bytes.length - 6)}.`,
      6,
      bytes.length - 1,
    );
    return {
      formatId: 'gif',
      formatName: GIF_NAME,
      summary: 'GIF header present; Logical Screen Descriptor is truncated.',
      regions,
      diagnostics,
      bloat,
      data: {
        version,
        width,
        height,
        packed,
        backgroundColorIndex,
        pixelAspectRatio,
        globalColorTable,
        globalColorTableRegionId,
        frames,
        trailerOffset,
      } satisfies GifParsedData,
    };
  }

  width = littleEndian16(bytes, 6);
  height = littleEndian16(bytes, 8);
  packed = bytes[10];
  backgroundColorIndex = bytes[11];
  pixelAspectRatio = bytes[12];
  addRegion({
    id: 'gif-logical-screen',
    name: 'Logical Screen Descriptor',
    start: 6,
    end: 12,
    colorIndex: 2,
    category: 'metadata',
    summary: `${width} × ${height} logical screen; ${packed & 0x80 ? 'global color table present' : 'no global color table'}.`,
    fields: [
      { key: 'Width', value: `${width} px`, offset: 6, length: 2 },
      { key: 'Height', value: `${height} px`, offset: 8, length: 2 },
      { key: 'Packed flags', value: `0x${packed.toString(16).padStart(2, '0').toUpperCase()}`, offset: 10, length: 1 },
      { key: 'Background index', value: String(backgroundColorIndex), offset: 11, length: 1 },
      { key: 'Pixel aspect ratio', value: String(pixelAspectRatio), offset: 12, length: 1 },
    ],
  });

  let position = 13;
  if ((packed & 0x80) !== 0) {
    const tableSize = 1 << ((packed & 0x07) + 1);
    const expectedBytes = tableSize * 3;
    const availableBytes = Math.max(0, bytes.length - position);
    const tableBytes = Math.min(expectedBytes, availableBytes);
    const tableEnd = position + tableBytes - 1;
    globalColorTableRegionId = 'gif-global-color-table';

    if (tableBytes > 0) {
      addRegion({
        id: globalColorTableRegionId,
        name: 'Global Color Table',
        start: position,
        end: tableEnd,
        colorIndex: 4,
        category: 'index',
        summary: `${Math.floor(tableBytes / 3)} of ${tableSize} RGB palette entries are present.`,
        fields: [
          { key: 'Declared entries', value: String(tableSize), offset: 10 },
          { key: 'Present entries', value: String(Math.floor(tableBytes / 3)), offset: position },
        ],
      });
    }

    for (let index = 0; index < tableSize && position + index * 3 + 2 < bytes.length; index += 1) {
      const start = position + index * 3;
      const red = bytes[start];
      const green = bytes[start + 1];
      const blue = bytes[start + 2];
      globalColorTable.push({
        index,
        red,
        green,
        blue,
        hex: colorHex(red, green, blue),
        start,
        end: start + 2,
      });
    }

    if (tableBytes < expectedBytes) {
      addDiagnostic(
        'error',
        'TRUNCATED_GLOBAL_COLOR_TABLE',
        `Global Color Table declares ${tableSize} entries (${expectedBytes} bytes), but only ${tableBytes} bytes remain.`,
        position,
        bytes.length - 1,
      );
      position = bytes.length;
    } else {
      position += expectedBytes;
    }
  }

  let pendingControl: PendingControl | null = null;
  let sawTrailer = false;

  while (position < bytes.length) {
    const blockStart = position;
    const marker = bytes[position];

    if (marker === 0x3b) {
      trailerOffset = position;
      sawTrailer = true;
      addRegion({
        id: 'gif-trailer',
        name: 'Trailer',
        start: position,
        end: position,
        colorIndex: 8,
        category: 'trailer',
        summary: 'GIF data stream terminator.',
        fields: [{ key: 'Trailer', value: '0x3B', offset: position, length: 1 }],
      });
      position += 1;
      break;
    }

    if (marker === 0x21) {
      if (position + 1 >= bytes.length) {
        addDiagnostic('error', 'TRUNCATED_EXTENSION', 'Extension introducer has no label byte.', blockStart, bytes.length - 1);
        addRegion({
          id: `gif-extension-${blockStart}`,
          name: 'Truncated Extension',
          start: blockStart,
          end: bytes.length - 1,
          colorIndex: 6,
          category: 'metadata',
          summary: 'Extension block is missing its label.',
        });
        position = bytes.length;
        break;
      }

      const label = bytes[position + 1];
      if (label === 0xf9) {
        if (position + 2 >= bytes.length) {
          addDiagnostic('error', 'TRUNCATED_GRAPHIC_CONTROL', 'Graphic Control Extension is missing its block size.', blockStart, bytes.length - 1);
          addRegion({
            id: `gif-gce-${blockStart}`,
            name: 'Graphic Control Extension',
            start: blockStart,
            end: bytes.length - 1,
            colorIndex: 6,
            category: 'metadata',
            summary: 'Graphic control fields are truncated.',
          });
          position = bytes.length;
          break;
        }

        const blockSize = bytes[position + 2];
        const dataStart = position + 3;
        const availableData = Math.max(0, Math.min(blockSize, bytes.length - dataStart));
        const terminatorOffset = dataStart + blockSize;
        const hasTerminator = terminatorOffset < bytes.length;
        const regionEnd = hasTerminator ? terminatorOffset : Math.max(blockStart, bytes.length - 1);
        let controlPacked: number | null = null;
        let delayCs: number | null = null;
        let transparentIndex: number | null = null;

        if (availableData > 0) controlPacked = bytes[dataStart];
        if (availableData >= 3) delayCs = littleEndian16(bytes, dataStart + 1);
        if (availableData >= 4) transparentIndex = bytes[dataStart + 3];
        const disposalMethod = controlPacked === null ? null : (controlPacked >> 2) & 0x07;

        if (blockSize !== 4) {
          addDiagnostic(
            'warning',
            'UNEXPECTED_GRAPHIC_CONTROL_SIZE',
            `Graphic Control Extension declares ${blockSize} data bytes; GIF specifies 4.`,
            position + 2,
            position + 2,
          );
        }
        if (availableData < blockSize) {
          addDiagnostic(
            'error',
            'TRUNCATED_GRAPHIC_CONTROL',
            `Graphic Control Extension declares ${blockSize} data bytes, but only ${availableData} remain.`,
            dataStart,
            bytes.length - 1,
          );
        } else if (!hasTerminator) {
          addDiagnostic('error', 'MISSING_GRAPHIC_CONTROL_TERMINATOR', 'Graphic Control Extension has no block terminator.', blockStart, bytes.length - 1);
        } else if (bytes[terminatorOffset] !== 0) {
          addDiagnostic(
            'warning',
            'INVALID_GRAPHIC_CONTROL_TERMINATOR',
            `Graphic Control Extension terminator is 0x${bytes[terminatorOffset].toString(16).padStart(2, '0').toUpperCase()}, expected 0x00.`,
            terminatorOffset,
            terminatorOffset,
          );
        }

        addRegion({
          id: `gif-gce-${blockStart}`,
          name: 'Graphic Control Extension',
          start: blockStart,
          end: regionEnd,
          colorIndex: 6,
          category: 'metadata',
          summary: `Frame delay ${delayCs === null ? 'unknown' : `${delayCs} cs`} · disposal ${disposalMethod ?? 'unknown'}.`,
          fields: [
            { key: 'Block size', value: `${blockSize} bytes`, offset: position + 2, length: 1 },
            ...(controlPacked === null
              ? []
              : [{ key: 'Packed flags', value: `0x${controlPacked.toString(16).padStart(2, '0').toUpperCase()}`, offset: dataStart, length: 1 }]),
            ...(delayCs === null
              ? []
              : [{ key: 'Delay', value: `${delayCs} cs (${(delayCs / 100).toFixed(2)} s)`, offset: dataStart + 1, length: 2 }]),
            ...(transparentIndex === null
              ? []
              : [{ key: 'Transparent index', value: String(transparentIndex), offset: dataStart + 3, length: 1 }]),
          ],
        });

        pendingControl = { delayCs, disposalMethod, transparentIndex };
        position = hasTerminator ? terminatorOffset + 1 : bytes.length;
        continue;
      }

      let cursor = position + 2;
      let subBlockCount = 0;
      let payloadBytes = 0;
      let terminated = false;
      while (cursor < bytes.length) {
        const size = bytes[cursor];
        cursor += 1;
        if (size === 0) {
          terminated = true;
          break;
        }
        subBlockCount += 1;
        if (cursor + size > bytes.length) {
          payloadBytes += bytes.length - cursor;
          cursor = bytes.length;
          break;
        }
        payloadBytes += size;
        cursor += size;
      }

      const extensionEnd = Math.max(blockStart, Math.min(bytes.length - 1, cursor - 1));
      const extensionNames: Record<number, string> = {
        0x01: 'Plain Text Extension',
        0xff: 'Application Extension',
        0xfe: 'Comment Extension',
      };
      const extensionName = extensionNames[label] ?? `Extension 0x${label.toString(16).padStart(2, '0').toUpperCase()}`;
      if (!terminated) {
        addDiagnostic(
          'error',
          'TRUNCATED_EXTENSION_SUB_BLOCKS',
          `${extensionName} is missing its zero-length sub-block terminator or has a truncated sub-block.`,
          blockStart,
          bytes.length - 1,
        );
      }
      addRegion({
        id: `gif-extension-${blockStart}`,
        name: extensionName,
        start: blockStart,
        end: extensionEnd,
        colorIndex: 6,
        category: 'metadata',
        summary: `${subBlockCount} data sub-blocks · ${payloadBytes} payload bytes.`,
        fields: [{ key: 'Extension label', value: `0x${label.toString(16).padStart(2, '0').toUpperCase()}`, offset: position + 1, length: 1 }],
      });
      position = cursor;
      continue;
    }

    if (marker === 0x2c) {
      if (position + 9 >= bytes.length) {
        addDiagnostic(
          'error',
          'TRUNCATED_IMAGE_DESCRIPTOR',
          `Image Descriptor requires 10 bytes including its separator; found ${bytes.length - position}.`,
          blockStart,
          bytes.length - 1,
        );
        addRegion({
          id: `gif-frame-${frames.length}-descriptor`,
          name: `Frame ${frames.length} Image Descriptor`,
          start: blockStart,
          end: bytes.length - 1,
          colorIndex: 3,
          category: 'index',
          summary: 'Image descriptor is truncated.',
        });
        position = bytes.length;
        break;
      }

      const descriptorEnd = position + 9;
      const left = littleEndian16(bytes, position + 1);
      const top = littleEndian16(bytes, position + 3);
      const frameWidth = littleEndian16(bytes, position + 5);
      const frameHeight = littleEndian16(bytes, position + 7);
      const imagePacked = bytes[position + 9];
      const frameIndex = frames.length;
      const hasLocalTable = (imagePacked & 0x80) !== 0;
      const frame: GifFrame = {
        index: frameIndex,
        descriptorStart: position,
        descriptorEnd,
        imageEnd: descriptorEnd,
        left,
        top,
        width: frameWidth,
        height: frameHeight,
        interlaced: (imagePacked & 0x40) !== 0,
        localColorTable: hasLocalTable,
        delayCs: pendingControl?.delayCs ?? null,
        disposalMethod: pendingControl?.disposalMethod ?? null,
        transparentIndex: pendingControl?.transparentIndex ?? null,
        lzwMinCodeSize: null,
        lzwDataBytes: 0,
        lzwSubBlocks: 0,
      };
      pendingControl = null;

      addRegion({
        id: `gif-frame-${frameIndex}-descriptor`,
        name: `Frame ${frameIndex + 1} Image Descriptor`,
        start: position,
        end: descriptorEnd,
        colorIndex: 3,
        category: 'index',
        summary: `${frameWidth} × ${frameHeight} image at (${left}, ${top})${frame.interlaced ? ' · interlaced' : ''}.`,
        fields: [
          { key: 'Left', value: `${left} px`, offset: position + 1, length: 2 },
          { key: 'Top', value: `${top} px`, offset: position + 3, length: 2 },
          { key: 'Width', value: `${frameWidth} px`, offset: position + 5, length: 2 },
          { key: 'Height', value: `${frameHeight} px`, offset: position + 7, length: 2 },
          { key: 'Packed flags', value: `0x${imagePacked.toString(16).padStart(2, '0').toUpperCase()}`, offset: position + 9, length: 1 },
        ],
      });
      position = descriptorEnd + 1;

      if (hasLocalTable) {
        const localEntries = 1 << ((imagePacked & 0x07) + 1);
        const localBytes = localEntries * 3;
        const localStart = position;
        const available = Math.max(0, Math.min(localBytes, bytes.length - localStart));
        if (available > 0) {
          addRegion({
            id: `gif-frame-${frameIndex}-local-color-table`,
            name: `Frame ${frameIndex + 1} Local Color Table`,
            start: localStart,
            end: localStart + available - 1,
            colorIndex: 4,
            category: 'index',
            summary: `${Math.floor(available / 3)} of ${localEntries} local RGB entries are present.`,
          });
        }
        if (available < localBytes) {
          addDiagnostic(
            'error',
            'TRUNCATED_LOCAL_COLOR_TABLE',
            `Frame ${frameIndex + 1} declares ${localEntries} local palette entries, but only ${available} bytes remain.`,
            localStart,
            bytes.length - 1,
          );
          frame.imageEnd = bytes.length - 1;
          frames.push(frame);
          position = bytes.length;
          break;
        }
        position += localBytes;
      }

      if (position >= bytes.length) {
        addDiagnostic('error', 'MISSING_LZW_CODE_SIZE', `Frame ${frameIndex + 1} has no LZW minimum code size byte.`, position, bytes.length - 1);
        frames.push(frame);
        break;
      }

      frame.lzwMinCodeSize = bytes[position];
      const lzwCodeSizeOffset = position;
      addRegion({
        id: `gif-frame-${frameIndex}-lzw-code-size`,
        name: `Frame ${frameIndex + 1} LZW Minimum Code Size`,
        start: position,
        end: position,
        colorIndex: 5,
        category: 'code',
        summary: `LZW initial code width: ${frame.lzwMinCodeSize} bits.`,
        fields: [{ key: 'Minimum code size', value: `${frame.lzwMinCodeSize} bits`, offset: position, length: 1 }],
      });
      if (frame.lzwMinCodeSize < 2 || frame.lzwMinCodeSize > 8) {
        addDiagnostic(
          'warning',
          'INVALID_LZW_CODE_SIZE',
          `Frame ${frameIndex + 1} has LZW minimum code size ${frame.lzwMinCodeSize}; GIF expects 2–8.`,
          lzwCodeSizeOffset,
          lzwCodeSizeOffset,
        );
      }
      position += 1;

      const lzwDataStart = position;
      let lzwCursor = position;
      let lzwTerminated = false;
      while (lzwCursor < bytes.length) {
        const subBlockSize = bytes[lzwCursor];
        lzwCursor += 1;
        if (subBlockSize === 0) {
          lzwTerminated = true;
          break;
        }
        frame.lzwSubBlocks += 1;
        const remaining = bytes.length - lzwCursor;
        if (subBlockSize > remaining) {
          frame.lzwDataBytes += remaining;
          lzwCursor = bytes.length;
          break;
        }
        frame.lzwDataBytes += subBlockSize;
        lzwCursor += subBlockSize;
      }

      if (lzwCursor > lzwDataStart) {
        addRegion({
          id: `gif-frame-${frameIndex}-lzw-data`,
          name: `Frame ${frameIndex + 1} LZW Data Blocks`,
          start: lzwDataStart,
          end: Math.min(bytes.length - 1, lzwCursor - 1),
          colorIndex: 5,
          category: 'code',
          summary: `${frame.lzwSubBlocks} sub-blocks · ${frame.lzwDataBytes} compressed data bytes.`,
          fields: [
            { key: 'Sub-blocks', value: String(frame.lzwSubBlocks), offset: lzwDataStart },
            { key: 'Compressed bytes', value: String(frame.lzwDataBytes), offset: lzwDataStart },
          ],
        });
      }
      if (!lzwTerminated) {
        addDiagnostic(
          'error',
          'TRUNCATED_LZW_SUB_BLOCKS',
          `Frame ${frameIndex + 1} LZW data is missing its zero-length terminator or has a truncated sub-block.`,
          lzwDataStart,
          bytes.length - 1,
        );
      }
      frame.imageEnd = Math.max(descriptorEnd, Math.min(bytes.length - 1, lzwCursor - 1));
      frames.push(frame);
      position = lzwCursor;
      continue;
    }

    addDiagnostic(
      'warning',
      'UNKNOWN_BLOCK_MARKER',
      `Unexpected byte 0x${marker.toString(16).padStart(2, '0').toUpperCase()} where a GIF block separator was expected.`,
      blockStart,
      blockStart,
    );
    addRegion({
      id: `gif-unknown-${blockStart}`,
      name: 'Unknown Block Marker',
      start: blockStart,
      end: blockStart,
      colorIndex: 7,
      category: 'payload',
      summary: 'Unrecognized byte between GIF data blocks.',
    });
    position += 1;
  }

  if (!sawTrailer && bytes.length > 0) {
    addDiagnostic('warning', 'MISSING_GIF_TRAILER', 'GIF data stream has no 0x3B trailer byte.', Math.max(0, bytes.length - 1), bytes.length - 1);
  }
  if (sawTrailer && position < bytes.length) {
    addRegion({
      id: 'gif-trailing-data',
      name: 'Trailing Data',
      start: position,
      end: bytes.length - 1,
      colorIndex: 7,
      category: 'payload',
      summary: `${bytes.length - position} bytes follow the GIF trailer.`,
    });
    addDiagnostic(
      'warning',
      'TRAILING_DATA_AFTER_TRAILER',
      `${bytes.length - position} bytes follow the GIF trailer; this can indicate a polyglot or appended payload.`,
      position,
      bytes.length - 1,
    );
  }

  for (const region of regions) {
    bloat.push({
      label: region.name,
      bytes: region.end - region.start + 1,
      colorIndex: region.colorIndex as ColorIndex,
      regionId: region.id,
    });
  }

  const frameSummary = `${frames.length} frame${frames.length === 1 ? '' : 's'}`;
  return {
    formatId: 'gif',
    formatName: GIF_NAME,
    summary: `${version} · ${width} × ${height} logical screen · ${frameSummary}${diagnostics.length ? ` · ${diagnostics.length} diagnostic${diagnostics.length === 1 ? '' : 's'}` : ''}.`,
    regions,
    diagnostics,
    bloat,
    data: {
      version,
      width,
      height,
      packed,
      backgroundColorIndex,
      pixelAspectRatio,
      globalColorTable,
      globalColorTableRegionId,
      frames,
      trailerOffset,
    } satisfies GifParsedData,
  };
}
