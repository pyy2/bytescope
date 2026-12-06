import { hexOffset } from '../../core/rangeIndex';
import type { BloatSlice, ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';

const FIXED_HEADER = 27;
// Bound the inspector model even for files made entirely of empty pages.
const PAGE_LIMIT = 16_384;

export interface OggPage {
  index: number;
  header: ByteRegion;
  table?: ByteRegion;
  body?: ByteRegion;
  end: number;
  flags: number;
  serial: number;
  sequence: number;
  granule: string;
  streamIndex: number;
  laces: Uint8Array;
  segmentCount: number;
  crcStatus: 'verified' | 'mismatch' | 'incomplete';
}

export interface OggData {
  pages: OggPage[];
  streamCount: number;
}

interface StreamState {
  index: number;
  last: OggPage;
  openPacket: boolean;
}

function hasCapture(bytes: Uint8Array, offset: number): boolean {
  return bytes[offset] === 0x4f && bytes[offset + 1] === 0x67
    && bytes[offset + 2] === 0x67 && bytes[offset + 3] === 0x53;
}

export function detectOgg(bytes: Uint8Array, _fileName?: string): boolean {
  return hasCapture(bytes, 0);
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  let crc = value << 24;
  for (let bit = 0; bit < 8; bit++) {
    crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  return crc >>> 0;
});

// Ogg uses MSB-first CRC-32, seeded with zero, with the checksum field zeroed.
export function pageChecksum(page: Uint8Array): number {
  let crc = 0;
  for (let i = 0; i < page.length; i++) {
    const byte = i >= 22 && i < 26 ? 0 : page[i];
    crc = (crc << 8) ^ crcTable[(crc >>> 24) ^ byte];
  }
  return crc >>> 0;
}

export function flagNames(flags: number): string {
  const names: string[] = [];
  if (flags & 1) names.push('Continued');
  if (flags & 2) names.push('BOS');
  if (flags & 4) names.push('EOS');
  if (flags & 0xf8) names.push('Reserved bits');
  return names.join(' · ') || 'None';
}

function trackStream(page: OggPage, streams: Map<number, StreamState>, diagnostics: FormatDiagnostic[]) {
  const previous = streams.get(page.serial);
  const start = page.header.start;
  function warn(code: string, message: string, offset: number, length = 1) {
    diagnostics.push({ code, severity: 'warning', message, start: start + offset, end: start + offset + length - 1 });
  }

  const expectedSequence = previous ? (previous.last.sequence + 1) >>> 0 : 0;
  if (page.sequence !== expectedSequence) {
    warn('SEQUENCE_GAP', `Expected sequence ${expectedSequence} for stream ${hexOffset(page.serial, 8)}, found ${page.sequence}.`, 18, 4);
  }
  if (!previous && !(page.flags & 2)) {
    warn('MISSING_BOS', 'The first observed page of this stream lacks the BOS flag.', 5);
  }
  if (previous && (page.flags & 2)) {
    warn('REPEATED_BOS', 'This serial number already has a beginning page.', 5);
  }
  if (previous && (previous.last.flags & 4)) {
    warn('AFTER_EOS', 'This stream already had an end page.', 5);
  }
  // A lost page can change the continuation state. Only compare adjacent sequences.
  if (page.segmentCount && page.sequence === expectedSequence
      && Boolean(page.flags & 1) !== (previous?.openPacket ?? false)) {
    warn('CONTINUATION_MISMATCH', 'The continuation flag disagrees with the preceding packet boundary.', 5);
  }
  const openPacket = page.laces.length
    ? page.laces[page.laces.length - 1] === 255
    : previous?.openPacket ?? false;
  if (openPacket && (page.flags & 4) && page.crcStatus !== 'incomplete') {
    warn('UNFINISHED_PACKET', 'EOS leaves the final packet unfinished.', 5);
  }
  streams.set(page.serial, { index: page.streamIndex, last: page, openPacket });
}

export function parseOgg(bytes: Uint8Array): ParsedFile & { data: OggData } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const pages: OggPage[] = [];
  const streams = new Map<number, StreamState>();
  const totals = new Map<string, BloatSlice>();
  let start = 0;

  function addRegion(region: ByteRegion, label: string) {
    regions.push(region);
    const size = region.end - region.start + 1;
    const slice = totals.get(label);
    if (slice) slice.bytes += size;
    else totals.set(label, { label, bytes: size, colorIndex: region.colorIndex, regionId: region.id });
    return region;
  }

  function stop(code: string, message: string, fault = start) {
    diagnostics.push({
      severity: code === 'PAGE_LIMIT' ? 'info' : 'error',
      code, message, start: fault,
      end: code === 'UNSUPPORTED_VERSION' ? fault : bytes.length - 1,
    });
    addRegion({
      id: 'ogg-remainder', name: 'Unparsed bytes', start, end: bytes.length - 1,
      category: 'trailer', colorIndex: 8, summary: message,
    }, 'Unparsed bytes');
  }

  if (!bytes.length) {
    diagnostics.push({ severity: 'error', code: 'EMPTY_FILE', message: 'The file contains no Ogg page.' });
  }

  while (start < bytes.length) {
    if (pages.length === PAGE_LIMIT) {
      stop('PAGE_LIMIT', `Inspection stopped after ${PAGE_LIMIT.toLocaleString()} pages.`);
      break;
    }
    if (bytes.length - start < 4 || !hasCapture(bytes, start)) {
      stop('MISSING_CAPTURE', 'Expected the four-byte OggS capture pattern at the page boundary.');
      break;
    }
    if (bytes.length - start < FIXED_HEADER) {
      stop('TRUNCATED_HEADER', 'The fixed page header requires 27 bytes.');
      break;
    }
    if (bytes[start + 4] !== 0) {
      stop('UNSUPPORTED_VERSION', `Unknown Ogg framing version ${bytes[start + 4]}.`, start + 4);
      break;
    }

    const flags = bytes[start + 5];
    const granule = view.getBigInt64(start + 6, true).toString();
    const serial = view.getUint32(start + 14, true);
    const sequence = view.getUint32(start + 18, true);
    const storedCrc = view.getUint32(start + 22, true);
    const segmentCount = bytes[start + 26];
    const tableStart = start + FIXED_HEADER;
    const bodyStart = tableStart + segmentCount;
    const laces = bytes.subarray(tableStart, bodyStart);
    const declaredBytes = laces.reduce((sum, size) => sum + size, 0);
    const next = Math.min(bytes.length, bodyStart + declaredBytes);
    const id = `ogg-page-${pages.length}`;
    const header = addRegion({
      id: `${id}-header`, name: `Page ${pages.length + 1} header`, category: 'header', colorIndex: 1,
      start, end: tableStart - 1, summary: `Stream ${hexOffset(serial, 8)} · sequence ${sequence}`,
      fields: [
        { key: 'Capture', value: 'OggS', offset: start, length: 4 },
        { key: 'Version', value: '0', offset: start + 4, length: 1 },
        { key: 'Flags', value: flagNames(flags), offset: start + 5, length: 1 },
        { key: 'Granule position', value: granule, offset: start + 6, length: 8 },
        { key: 'Stream serial', value: hexOffset(serial, 8), offset: start + 14, length: 4 },
        { key: 'Page sequence', value: String(sequence), offset: start + 18, length: 4 },
        { key: 'CRC', value: hexOffset(storedCrc, 8), offset: start + 22, length: 4 },
        { key: 'Segments', value: String(segmentCount), offset: start + 26, length: 1 },
      ],
    }, 'Page headers');

    const page: OggPage = {
      index: pages.length, end: next - 1, header, flags, serial, sequence, granule,
      streamIndex: streams.get(serial)?.index ?? streams.size, laces, segmentCount, crcStatus: 'incomplete',
    };
    if (laces.length) {
      page.table = addRegion({
        id: `${id}-table`, name: 'Lacing table', category: 'index', colorIndex: 3,
        start: tableStart, end: tableStart + laces.length - 1,
        summary: `${laces.length} of ${segmentCount} lacing entries available.`,
      }, 'Lacing tables');
    }
    if (bodyStart < next) {
      page.body = addRegion({
        id: `${id}-body`, name: 'Page body', category: 'payload', colorIndex: 5,
        start: bodyStart, end: next - 1, summary: `${next - bodyStart} of ${declaredBytes} payload bytes available.`,
      }, 'Page bodies');
    }
    if (flags & 0xf8) {
      diagnostics.push({
        severity: 'warning', code: 'RESERVED_FLAGS', message: 'Reserved header flag bits are set.',
        start: start + 5, end: start + 5,
      });
    }
    if (laces.length < segmentCount) {
      diagnostics.push({
        severity: 'error', code: 'TRUNCATED_LACING', message: `Only ${laces.length} of ${segmentCount} lacing entries are present.`,
        start: start + 26, end: next - 1,
      });
    } else if (bodyStart + declaredBytes > bytes.length) {
      diagnostics.push({
        severity: 'error', code: 'TRUNCATED_BODY', message: `The table declares ${declaredBytes} payload bytes, but only ${next - bodyStart} remain.`,
        start: tableStart, end: bodyStart - 1,
      });
    } else {
      const computed = pageChecksum(bytes.subarray(start, next));
      page.crcStatus = computed === storedCrc ? 'verified' : 'mismatch';
      if (page.crcStatus === 'mismatch') {
        diagnostics.push({
          severity: 'error', code: 'CRC_MISMATCH', message: `Stored CRC ${hexOffset(storedCrc, 8)} differs from computed ${hexOffset(computed, 8)}.`,
          start: start + 22, end: start + 25,
        });
      }
    }
    pages.push(page);
    trackStream(page, streams, diagnostics);
    start = next;
  }

  if (start === bytes.length && pages.at(-1)?.crcStatus !== 'incomplete') {
    for (const { last } of streams.values()) {
      if (!(last.flags & 4)) {
        diagnostics.push({
          severity: 'warning', code: 'MISSING_EOS', message: `Stream ${hexOffset(last.serial, 8)} ends without EOS.`,
          start: last.header.start + 5, end: last.header.start + 5,
        });
      }
    }
  }
  return {
    formatId: 'ogg', formatName: 'Ogg Container',
    summary: `${pages.length} page${pages.length === 1 ? '' : 's'} across ${streams.size} logical stream${streams.size === 1 ? '' : 's'}.`,
    regions, diagnostics, bloat: [...totals.values()], data: { pages, streamCount: streams.size },
  };
}
