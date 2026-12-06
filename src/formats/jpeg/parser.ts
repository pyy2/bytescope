import type {
  BloatSlice,
  ByteRegion,
  ColorIndex,
  FormatDiagnostic,
  ParsedFile,
} from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export interface JpegMarker {
  code: number;
  name: string;
  start: number;
  end: number;
  payloadStart: number;
  payloadLength: number;
  declaredLength?: number;
  detail?: string;
}

export interface JpegQuantizationTable {
  id: number;
  precision: 8 | 16;
  values: number[];
  valueOffsets: number[];
  start: number;
  end: number;
  valuesStart: number;
}

export interface JpegComponent {
  id: number;
  horizontalSampling: number;
  verticalSampling: number;
  quantizationTable: number;
}

export interface JpegData {
  markers: JpegMarker[];
  quantizationTables: JpegQuantizationTable[];
  components: JpegComponent[];
  width: number;
  height: number;
  precision: number;
  hasExif: boolean;
  hasGps: boolean;
  scanCount: number;
}

const ZIGZAG_TO_NATURAL = [
  0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5,
  12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
  35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51,
  58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63,
];

const STANDALONE_MARKERS = new Set([0x01, 0xd8, 0xd9, 0xd0, 0xd1, 0xd2, 0xd3, 0xd4, 0xd5, 0xd6, 0xd7]);

function markerName(code: number): string {
  if (code >= 0xe0 && code <= 0xef) return `APP${code - 0xe0}`;
  if (code >= 0xc0 && code <= 0xcf) {
    const names: Record<number, string> = {
      0xc0: 'SOF0', 0xc1: 'SOF1', 0xc2: 'SOF2', 0xc3: 'SOF3',
      0xc4: 'DHT', 0xc5: 'SOF5', 0xc6: 'SOF6', 0xc7: 'SOF7',
      0xc8: 'JPG', 0xc9: 'SOF9', 0xca: 'SOF10', 0xcb: 'SOF11',
      0xcc: 'DAC', 0xcd: 'SOF13', 0xce: 'SOF14', 0xcf: 'SOF15',
    };
    return names[code] ?? `JPEG-${code.toString(16).toUpperCase()}`;
  }
  const known: Record<number, string> = {
    0xc4: 'DHT', 0xdb: 'DQT', 0xdd: 'DRI', 0xda: 'SOS',
    0xd8: 'SOI', 0xd9: 'EOI', 0xdc: 'DNL', 0xfe: 'COM', 0x01: 'TEM',
  };
  return known[code] ?? `MARKER-FF${code.toString(16).padStart(2, '0').toUpperCase()}`;
}

function markerColor(code: number): ColorIndex {
  if (code === 0xd8 || code === 0xd9) return 1;
  if (code === 0xe1 || code === 0xfe) return 6;
  if (code === 0xdb || code === 0xc4) return 4;
  if (code === 0xc0 || code === 0xc2) return 2;
  if (code === 0xda) return 5;
  if (code >= 0xe0 && code <= 0xef) return 6;
  return 3;
}

function readU16(bytes: Uint8Array, offset: number, littleEndian = false): number {
  if (offset < 0 || offset + 1 >= bytes.length) return 0;
  return littleEndian
    ? bytes[offset] | (bytes[offset + 1] << 8)
    : (bytes[offset] << 8) | bytes[offset + 1];
}

function readU32(bytes: Uint8Array, offset: number, littleEndian: boolean): number {
  if (offset < 0 || offset + 3 >= bytes.length) return 0;
  if (littleEndian) {
    return (bytes[offset] + bytes[offset + 1] * 0x100 + bytes[offset + 2] * 0x10000 + bytes[offset + 3] * 0x1000000) >>> 0;
  }
  return (bytes[offset] * 0x1000000 + (bytes[offset + 1] << 16) + (bytes[offset + 2] << 8) + bytes[offset + 3]) >>> 0;
}

function inspectExif(bytes: Uint8Array, start: number, length: number): { isExif: boolean; hasGps: boolean } {
  if (length < 14 || start < 0 || start + length > bytes.length) return { isExif: false, hasGps: false };
  if (bytes[start] !== 0x45 || bytes[start + 1] !== 0x78 || bytes[start + 2] !== 0x69 || bytes[start + 3] !== 0x66 || bytes[start + 4] !== 0 || bytes[start + 5] !== 0) {
    return { isExif: false, hasGps: false };
  }

  const tiff = start + 6;
  const littleEndian = bytes[tiff] === 0x49 && bytes[tiff + 1] === 0x49;
  const bigEndian = bytes[tiff] === 0x4d && bytes[tiff + 1] === 0x4d;
  if ((!littleEndian && !bigEndian) || readU16(bytes, tiff + 2, littleEndian) !== 42) {
    return { isExif: true, hasGps: false };
  }

  const ifdOffset = readU32(bytes, tiff + 4, littleEndian);
  const ifd = tiff + ifdOffset;
  if (ifd < tiff || ifd + 2 > start + length) return { isExif: true, hasGps: false };
  const count = readU16(bytes, ifd, littleEndian);
  const safeCount = Math.min(count, Math.floor((start + length - ifd - 2) / 12));
  for (let i = 0; i < safeCount; i++) {
    const entry = ifd + 2 + i * 12;
    if (readU16(bytes, entry, littleEndian) === 0x8825) return { isExif: true, hasGps: true };
  }
  return { isExif: true, hasGps: false };
}

function addDiagnostic(
  diagnostics: FormatDiagnostic[],
  severity: FormatDiagnostic['severity'],
  code: string,
  message: string,
  start: number,
  end: number,
): void {
  diagnostics.push({ severity, code, message, start: Math.max(0, start), end: Math.max(0, end) });
}

export function detectJpeg(bytes: Uint8Array, fileName?: string): boolean {
  const hasMagic = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return hasMagic || Boolean(fileName && /\.(jpe?g)$/i.test(fileName));
}

export function parseJpeg(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const markers: JpegMarker[] = [];
  const quantizationTables: JpegQuantizationTable[] = [];
  const components: JpegComponent[] = [];
  let width = 0;
  let height = 0;
  let precision = 0;
  let hasExif = false;
  let hasGps = false;
  let scanCount = 0;

  const makeData = (): JpegData => ({
    markers,
    quantizationTables,
    components,
    width,
    height,
    precision,
    hasExif,
    hasGps,
    scanCount,
  });
  const finish = (summary: string): ParsedFile => ({
    formatId: 'jpeg',
    formatName: 'JPEG Image',
    summary,
    regions,
    diagnostics,
    bloat,
    data: makeData(),
  });
  const addRegion = (region: ByteRegion): void => {
    if (bytes.length === 0 || region.start < 0 || region.end < region.start || region.end >= bytes.length) return;
    regions.push(region);
    bloat.push({
      label: region.name,
      bytes: region.end - region.start + 1,
      colorIndex: region.colorIndex,
      regionId: region.id,
    });
  };

  if (bytes.length < 3 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    addDiagnostic(diagnostics, 'error', 'BAD_SIGNATURE', 'JPEG must begin with FF D8 FF (SOI followed by a marker prefix).', 0, Math.max(0, bytes.length - 1));
    return finish('Invalid or truncated JPEG signature.');
  }

  const soi: JpegMarker = { code: 0xd8, name: 'SOI', start: 0, end: 1, payloadStart: 2, payloadLength: 0 };
  markers.push(soi);
  addRegion({
    id: 'jpeg-marker-0', name: 'SOI', start: 0, end: 1, colorIndex: 1, category: 'header',
    summary: 'Start of Image marker.',
    fields: [{ key: 'Marker', value: 'FF D8', offset: 0, length: 2 }],
  });

  let pos = 2;
  let markerIndex = 1;
  let sawEoi = false;
  let sawSof0 = false;

  while (pos < bytes.length) {
    if (bytes[pos] !== 0xff) {
      const badStart = pos;
      while (pos < bytes.length && bytes[pos] !== 0xff) pos++;
      addDiagnostic(diagnostics, 'warning', 'MARKER_SYNC_LOST', 'Bytes outside an entropy scan are not part of a JPEG marker.', badStart, Math.max(badStart, pos - 1));
      if (pos >= bytes.length) break;
    }

    const markerStart = pos;
    while (pos < bytes.length && bytes[pos] === 0xff) pos++;
    if (pos >= bytes.length) {
      addDiagnostic(diagnostics, 'error', 'TRUNCATED_MARKER', 'Marker prefix has no marker code.', markerStart, bytes.length - 1);
      break;
    }

    const code = bytes[pos++];
    if (code === 0x00) {
      addDiagnostic(diagnostics, 'warning', 'STUFFED_BYTE_OUTSIDE_SCAN', 'FF 00 byte stuffing is only valid inside entropy-coded scan data.', markerStart, pos - 1);
      continue;
    }

    const name = markerName(code);
    if (STANDALONE_MARKERS.has(code)) {
      const marker: JpegMarker = { code, name, start: markerStart, end: pos - 1, payloadStart: pos, payloadLength: 0 };
      markers.push(marker);
      addRegion({
        id: `jpeg-marker-${markerIndex}`, name, start: markerStart, end: pos - 1,
        colorIndex: markerColor(code), category: code === 0xd9 ? 'trailer' : 'header',
        summary: code === 0xd9 ? 'End of Image marker.' : `${name} standalone marker.`,
        fields: [{ key: 'Marker', value: `FF ${code.toString(16).padStart(2, '0').toUpperCase()}`, offset: markerStart, length: pos - markerStart }],
      });
      markerIndex++;
      if (code === 0xd9) {
        sawEoi = true;
        if (pos < bytes.length) {
          const trailingStart = pos;
          addRegion({
            id: 'jpeg-trailing-data', name: 'Trailing data', start: trailingStart, end: bytes.length - 1,
            colorIndex: 8, category: 'trailer', summary: `${bytes.length - trailingStart} bytes follow EOI.`,
          });
          addDiagnostic(diagnostics, 'warning', 'TRAILING_DATA', `${bytes.length - pos} bytes follow the JPEG EOI marker.`, pos, bytes.length - 1);
        }
        break;
      }
      continue;
    }

    if (pos + 1 >= bytes.length) {
      addDiagnostic(diagnostics, 'error', 'TRUNCATED_SEGMENT_LENGTH', `${name} marker is missing its two-byte segment length.`, markerStart, bytes.length - 1);
      break;
    }

    const lengthOffset = pos;
    const declaredLength = readU16(bytes, lengthOffset);
    const payloadStart = lengthOffset + 2;
    if (declaredLength < 2) {
      const badEnd = Math.min(bytes.length - 1, lengthOffset + 1);
      addDiagnostic(diagnostics, 'error', 'INVALID_SEGMENT_LENGTH', `${name} segment length ${declaredLength} is smaller than the two-byte length field.`, markerStart, badEnd);
      break;
    }

    const declaredEnd = lengthOffset + declaredLength - 1;
    const segmentEnd = Math.min(bytes.length - 1, declaredEnd);
    const availablePayload = Math.max(0, Math.min(declaredLength - 2, bytes.length - payloadStart));
    const truncated = declaredEnd >= bytes.length;
    const marker: JpegMarker = {
      code,
      name,
      start: markerStart,
      end: segmentEnd,
      payloadStart,
      payloadLength: availablePayload,
      declaredLength,
    };

    if (truncated) {
      addDiagnostic(diagnostics, 'error', 'TRUNCATED_SEGMENT', `${name} declares ${declaredLength - 2} payload bytes but only ${availablePayload} remain.`, markerStart, bytes.length - 1);
    }

    if (code === 0xe0 && availablePayload >= 5 && String.fromCharCode(...bytes.subarray(payloadStart, payloadStart + 5)) === 'JFIF\0') {
      marker.detail = 'JFIF';
    } else if (code === 0xe1) {
      const exif = inspectExif(bytes, payloadStart, availablePayload);
      if (exif.isExif) {
        hasExif = true;
        marker.detail = exif.hasGps ? 'Exif · GPS IFD present' : 'Exif';
        if (exif.hasGps) {
          hasGps = true;
          addDiagnostic(diagnostics, 'warning', 'EXIF_GPS_PRIVACY', 'EXIF GPS directory is present and may reveal the image location.', payloadStart, payloadStart + availablePayload - 1);
        }
      }
    }

    if (code === 0xdb) {
      let tablePos = payloadStart;
      const payloadEnd = payloadStart + availablePayload;
      while (tablePos < payloadEnd) {
        const tableStart = tablePos;
        const descriptor = bytes[tablePos++];
        const tablePrecision = (descriptor >>> 4) === 0 ? 8 : 16;
        const tableId = descriptor & 0x0f;
        const valueBytes = tablePrecision / 8;
        const tableByteLength = 64 * valueBytes;
        if (tablePos + tableByteLength > payloadEnd) {
          addDiagnostic(diagnostics, 'error', 'TRUNCATED_DQT', `DQT table ${tableId} does not contain all 64 quantization values.`, tableStart, Math.max(tableStart, payloadEnd - 1));
          break;
        }
        const values = new Array<number>(64).fill(0);
        const valueOffsets = new Array<number>(64).fill(tablePos);
        for (let i = 0; i < 64; i++) {
          const value = valueBytes === 1 ? bytes[tablePos + i] : readU16(bytes, tablePos + i * 2);
          const naturalIndex = ZIGZAG_TO_NATURAL[i];
          values[naturalIndex] = value;
          valueOffsets[naturalIndex] = tablePos + i * valueBytes;
          if (value === 0) {
            const valueOffset = tablePos + i * valueBytes;
            addDiagnostic(diagnostics, 'warning', 'ZERO_DQT_VALUE', `Quantization table ${tableId} contains a zero coefficient.`, valueOffset, valueOffset + valueBytes - 1);
          }
        }
        quantizationTables.push({
          id: tableId,
          precision: tablePrecision,
          values,
          valueOffsets,
          start: tableStart,
          end: tablePos + tableByteLength - 1,
          valuesStart: tablePos,
        });
        tablePos += tableByteLength;
      }
      marker.detail = `${quantizationTables.length} quantization table(s) decoded`;
    }

    if (code === 0xc0 && availablePayload >= 6) {
      precision = bytes[payloadStart];
      height = readU16(bytes, payloadStart + 1);
      width = readU16(bytes, payloadStart + 3);
      const componentCount = bytes[payloadStart + 5];
      const expectedPayload = 6 + componentCount * 3;
      const completeCount = Math.min(componentCount, Math.floor(Math.max(0, availablePayload - 6) / 3));
      components.length = 0;
      for (let i = 0; i < completeCount; i++) {
        const componentOffset = payloadStart + 6 + i * 3;
        const sampling = bytes[componentOffset + 1];
        components.push({
          id: bytes[componentOffset],
          horizontalSampling: sampling >>> 4,
          verticalSampling: sampling & 0x0f,
          quantizationTable: bytes[componentOffset + 2],
        });
      }
      marker.detail = `${width} × ${height}, ${componentCount} component(s), ${precision}-bit`;
      sawSof0 = true;
      if (availablePayload < expectedPayload) {
        addDiagnostic(diagnostics, 'error', 'TRUNCATED_SOF0', 'SOF0 component records are incomplete.', payloadStart, Math.max(payloadStart, payloadStart + availablePayload - 1));
      }
    } else if (code === 0xc4 && availablePayload > 0) {
      let tablePos = payloadStart;
      const payloadEnd = payloadStart + availablePayload;
      let tableCount = 0;
      while (tablePos + 17 <= payloadEnd) {
        const tableClassAndId = bytes[tablePos];
        let symbolCount = 0;
        for (let i = 0; i < 16; i++) symbolCount += bytes[tablePos + 1 + i];
        const tableEnd = tablePos + 17 + symbolCount;
        if (tableEnd > payloadEnd) {
          addDiagnostic(diagnostics, 'error', 'TRUNCATED_DHT', 'Huffman table symbol list extends beyond its DHT segment.', tablePos, payloadEnd - 1);
          break;
        }
        tableCount++;
        tablePos = tableEnd;
        if (tableClassAndId === 0xff) break;
      }
      marker.detail = `${tableCount} Huffman table(s)`;
    } else if (code === 0xda) {
      scanCount++;
      const componentCount = availablePayload > 0 ? bytes[payloadStart] : 0;
      marker.detail = `Scan header · ${componentCount} component(s)`;
    }

    markers.push(marker);
    const category = code === 0xda ? 'index' : code === 0xdb || code === 0xc4 ? 'metadata' : code === 0xc0 ? 'metadata' : 'metadata';
    const fields = [
      { key: 'Marker', value: `${name} (FF ${code.toString(16).padStart(2, '0').toUpperCase()})`, offset: markerStart, length: pos - markerStart + 2 },
      { key: 'Segment length', value: `${declaredLength} bytes (includes length field)`, offset: lengthOffset, length: 2 },
      { key: 'Payload', value: `${availablePayload} bytes`, offset: payloadStart, length: availablePayload },
    ];
    if (marker.detail) fields.push({ key: 'Decoded', value: marker.detail, offset: payloadStart, length: Math.max(1, Math.min(availablePayload, 8)) });
    addRegion({
      id: `jpeg-marker-${markerIndex}`, name, start: markerStart, end: segmentEnd,
      colorIndex: markerColor(code), category,
      summary: `${name}: ${availablePayload} payload bytes${marker.detail ? ` · ${marker.detail}` : ''}.`,
      fields,
    });
    markerIndex++;

    if (truncated) break;
    pos = declaredEnd + 1;

    if (code === 0xda) {
      const scanStart = pos;
      while (pos < bytes.length) {
        if (bytes[pos] !== 0xff) {
          pos++;
          continue;
        }
        let look = pos + 1;
        while (look < bytes.length && bytes[look] === 0xff) look++;
        if (look >= bytes.length) {
          pos = bytes.length;
          break;
        }
        const nextCode = bytes[look];
        if (nextCode === 0x00 || (nextCode >= 0xd0 && nextCode <= 0xd7)) {
          pos = look + 1;
          continue;
        }
        break;
      }
      if (pos > scanStart) {
        const scanEnd = pos - 1;
        const scanId = `jpeg-scan-${scanCount}`;
        addRegion({
          id: scanId, name: `Entropy scan ${scanCount}`, start: scanStart, end: scanEnd,
          colorIndex: 5, category: 'payload',
          summary: `${scanEnd - scanStart + 1} entropy-coded bytes after SOS.`,
          fields: [{ key: 'Scan data', value: `${scanEnd - scanStart + 1} bytes`, offset: scanStart, length: scanEnd - scanStart + 1 }],
        });
      }
      if (pos >= bytes.length && (bytes.length < 2 || bytes[bytes.length - 2] !== 0xff || bytes[bytes.length - 1] !== 0xd9)) {
        addDiagnostic(diagnostics, 'error', 'TRUNCATED_SCAN', 'Entropy-coded scan reaches the end of the file without a following marker.', scanStart, bytes.length - 1);
      }
    }
  }

  if (!sawSof0) {
    addDiagnostic(diagnostics, 'warning', 'MISSING_SOF0', 'No baseline SOF0 frame header was found.', 0, Math.min(bytes.length - 1, 1));
  }
  if (!sawEoi) {
    addDiagnostic(diagnostics, 'warning', 'MISSING_EOI', 'JPEG has no End of Image marker.', Math.max(0, bytes.length - 1), Math.max(0, bytes.length - 1));
  }

  const markerSummary = `${width && height ? `${width} × ${height}` : 'Unknown dimensions'} JPEG, ${markers.length} markers, ${quantizationTables.length} DQT table(s), ${scanCount} scan(s).`;
  return finish(markerSummary);
}

export function markerOffsetLabel(marker: JpegMarker): string {
  return hexOffset(marker.start, 4);
}
