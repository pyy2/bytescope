import type { BloatSlice, ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

const WAL_HEADER = 32;
const FRAME_HEADER = 24;
const FORMAT_VERSION = 3007000;
const WAL_WORDS = [
  'Magic', 'Format version', 'Page size', 'Checkpoint sequence',
  'Salt 1', 'Salt 2', 'Checksum 1', 'Checksum 2',
];
const FRAME_WORDS = ['Page number', 'Commit size', 'Salt 1', 'Salt 2', 'Checksum 1', 'Checksum 2'];

type Pair = [number, number];

interface Checksum {
  stored: Pair;
  computed: Pair;
  matches: boolean;
}

export interface WalFrame {
  index: number;
  header: ByteRegion;
  page?: ByteRegion;
  pageNumber?: number;
  commitSize?: number;
  checksum?: Checksum;
  saltsMatch?: boolean;
  validPrefix: boolean;
}

export interface WalData {
  header?: ByteRegion;
  order?: 'little' | 'big';
  pageSize?: number;
  checksum?: Checksum;
  frames: WalFrame[];
  commits: number;
  lastCommit: number;
  remainder?: ByteRegion;
}

export function detectWal(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes.length >= 4 && bytes[0] === 0x37 && bytes[1] === 0x7f &&
    bytes[2] === 0x06 && (bytes[3] === 0x82 || bytes[3] === 0x83);
}

// Input words follow the magic's byte order. The two stored sums are always big-endian.
function accumulate(view: DataView, start: number, end: number, little: boolean, seed: Pair): Pair {
  let [s0, s1] = seed;
  for (let pos = start; pos < end; pos += 8) {
    s0 = (s0 + view.getUint32(pos, little) + s1) >>> 0;
    s1 = (s1 + view.getUint32(pos + 4, little) + s0) >>> 0;
  }
  return [s0, s1];
}

function compareChecksum(view: DataView, offset: number, computed: Pair): Checksum {
  const stored: Pair = [view.getUint32(offset), view.getUint32(offset + 4)];
  return { stored, computed, matches: stored[0] === computed[0] && stored[1] === computed[1] };
}

function headerRegion(view: DataView, start: number, frameIndex?: number): ByteRegion {
  const isWal = frameIndex === undefined;
  const labels = isWal ? WAL_WORDS : FRAME_WORDS;
  const fields: DecodedField[] = [];
  const end = Math.min(start + labels.length * 4, view.byteLength) - 1;
  for (const [i, key] of labels.entries()) {
    const offset = start + i * 4;
    if (offset + 3 > end) break;
    const word = view.getUint32(offset);
    const hex = isWal ? i === 0 || i >= 4 : i >= 2;
    fields.push({ key, value: hex ? hexOffset(word, 8) : String(word), offset, length: 4 });
  }
  return {
    id: isWal ? 'wal-header' : `frame-${frameIndex}-header`,
    name: isWal ? 'WAL header' : `Frame ${frameIndex} header`,
    start, end, fields,
    category: 'header',
    colorIndex: isWal ? 1 : 3,
    summary: isWal ? 'WAL generation and checksum seed.' : 'Page address, commit marker, generation salts and cumulative checksum.',
  };
}

export function parseWal(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const data: WalData = { frames: [], commits: 0, lastCommit: 0 };
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];

  function error(code: string, message: string, start: number, end: number) {
    diagnostics.push({ severity: 'error', code, message, ...(bytes.length ? { start, end } : {}) });
  }

  function result(summary: string): ParsedFile {
    const budget = new Map<string, BloatSlice>();
    for (const region of regions) {
      const label = region.category === 'header' && region.start > 0 ? 'Frame headers'
        : region.category === 'payload' ? 'Page images' : region.name;
      const slice = budget.get(label) ?? { label, bytes: 0, colorIndex: region.colorIndex, regionId: region.id };
      slice.bytes += region.end - region.start + 1;
      budget.set(label, slice);
    }
    return {
      formatId: 'sqlitewal', formatName: 'SQLite WAL Log', summary,
      regions, diagnostics, bloat: Array.from(budget.values()), data,
    };
  }

  if (bytes.length > 0) {
    data.header = headerRegion(view, 0);
    regions.push(data.header);
  }
  if (bytes.length < WAL_HEADER) {
    error('TRUNCATED_HEADER', `WAL header needs 32 bytes, found ${bytes.length}.`, 0, bytes.length - 1);
    return result('Incomplete WAL header.');
  }

  if (!detectWal(bytes)) {
    error('INVALID_MAGIC', 'Unrecognized WAL signature.', 0, 3);
  } else {
    data.order = bytes[3] === 0x82 ? 'little' : 'big';
    data.checksum = compareChecksum(view, 24, accumulate(view, 0, 24, data.order === 'little', [0, 0]));
    if (!data.checksum.matches) {
      error('HEADER_CHECKSUM', 'Stored checksum differs from the checksum of header bytes 0–23.', 24, 31);
    }
  }

  const version = view.getUint32(4);
  const pageSize = view.getUint32(8);
  data.pageSize = pageSize;
  const validSize = pageSize >= 512 && pageSize <= 65536 && (pageSize & (pageSize - 1)) === 0;
  if (version !== FORMAT_VERSION) {
    error('UNSUPPORTED_VERSION', `Unknown WAL format version ${version}.`, 4, 7);
  }
  if (!validSize) {
    error('INVALID_PAGE_SIZE', `Page size ${pageSize} must be a power of two from 512 to 65536.`, 8, 11);
  }
  if (!data.order || !data.checksum || !validSize || version !== FORMAT_VERSION) {
    if (bytes.length > WAL_HEADER) {
      data.remainder = {
        id: 'remainder', name: 'Unparsed bytes', start: WAL_HEADER, end: bytes.length - 1,
        colorIndex: 8, category: 'trailer', summary: 'Frame layout could not be established.',
      };
      regions.push(data.remainder);
    }
    return result('WAL header does not establish a supported frame layout.');
  }

  let rolling = data.checksum.computed;
  let validPrefix = data.checksum.matches;
  const little = data.order === 'little';
  const frameSize = FRAME_HEADER + pageSize;
  for (let start = WAL_HEADER; start < bytes.length; start += frameSize) {
    const index = data.frames.length + 1;
    const header = headerRegion(view, start, index);
    const frame: WalFrame = { index, header, validPrefix: false };
    data.frames.push(frame);
    regions.push(header);
    const available = bytes.length - start;
    if (available >= 4) frame.pageNumber = view.getUint32(start);
    if (available >= 8) frame.commitSize = view.getUint32(start + 4);
    if (available < FRAME_HEADER) {
      error('TRUNCATED_FRAME_HEADER', `Frame ${index} has ${available} of 24 header bytes.`, start, header.end);
      break;
    }

    if (frame.pageNumber === 0 || frame.pageNumber === 0xffffffff) {
      error('INVALID_PAGE_NUMBER', `Frame ${index} has invalid page number ${frame.pageNumber}.`, start, start + 3);
      validPrefix = false;
    }
    frame.saltsMatch = view.getUint32(start + 8) === view.getUint32(16) &&
      view.getUint32(start + 12) === view.getUint32(20);
    if (!frame.saltsMatch) {
      diagnostics.push({
        severity: 'warning', code: 'SALT_MISMATCH', start: start + 8, end: start + 15,
        message: `Frame ${index} salts differ from the WAL header. This can indicate an older WAL generation.`,
      });
      validPrefix = false;
    }

    const pageStart = start + FRAME_HEADER;
    const pageBytes = Math.min(pageSize, available - FRAME_HEADER);
    if (pageBytes > 0) {
      frame.page = {
        id: `frame-${index}-page`, name: `Page ${frame.pageNumber} · frame ${index}`,
        start: pageStart, end: pageStart + pageBytes - 1, category: 'payload', colorIndex: 5,
        summary: `${pageBytes} of ${pageSize} bytes of the database page image.`,
      };
      regions.push(frame.page);
    }
    if (pageBytes < pageSize) {
      error('TRUNCATED_PAGE', `Frame ${index} contains ${pageBytes} of ${pageSize} page bytes.`,
        pageBytes ? pageStart : header.end, bytes.length - 1);
      break;
    }

    // Carry the computed pair through every frame, even beyond a failed comparison.
    rolling = accumulate(view, start, start + 8, little, rolling);
    rolling = accumulate(view, pageStart, pageStart + pageSize, little, rolling);
    frame.checksum = compareChecksum(view, start + 16, rolling);
    if (!frame.checksum.matches) {
      error('FRAME_CHECKSUM', `Frame ${index} differs from the cumulative checksum.`, start + 16, start + 23);
      validPrefix = false;
    }
    frame.validPrefix = validPrefix;
    if (validPrefix && frame.commitSize) {
      data.commits++;
      data.lastCommit = index;
    }
  }

  return result(`${pageSize}-byte pages · ${data.frames.length} frames · ${data.commits} verified commits.`);
}
