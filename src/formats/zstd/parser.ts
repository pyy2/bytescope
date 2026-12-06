import type {
  BloatSlice, ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile, RegionCategory,
} from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

const MAGIC = 0xfd2fb528;
const SKIPPABLE_BASE = 0x184d2a50;
const MAX_BLOCK_SIZE = 128 * 1024;
// A stream can contain arbitrarily many empty blocks. Bound workbench metadata.
const REGION_BUDGET = 8192;

function isSkippable(magic: number): boolean {
  return magic >= SKIPPABLE_BASE && magic <= SKIPPABLE_BASE + 15;
}

export function detectZstd(bytes: Uint8Array, _fileName?: string): boolean {
  if (bytes.length < 4) return false;
  const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0, true);
  return magic === MAGIC || isSkippable(magic);
}

const parts = {
  magic: ['Magic number', 'header', 1],
  descriptor: ['Frame header descriptor', 'header', 2],
  window: ['Window descriptor', 'header', 3],
  dictionary: ['Dictionary ID', 'header', 3],
  contentSize: ['Frame content size', 'header', 3],
  block: ['Block header', 'header', 4],
  raw: ['Raw bytes', 'payload', 5],
  rle: ['RLE symbol', 'payload', 6],
  compressed: ['Compressed data', 'payload', 7],
  checksum: ['Content checksum', 'trailer', 8],
  skipSize: ['Skippable frame size', 'header', 3],
  skipData: ['Skippable user data', 'metadata', 6],
  remainder: ['Unparsed bytes', 'payload', 8],
} as const satisfies Record<string, readonly [string, RegionCategory, ColorIndex]>;

type PartKind = keyof typeof parts;

export interface BitField extends DecodedField {
  offset: number;
  length: number;
  high: number;
  low: number;
}

export interface ZstdPart extends ByteRegion {
  kind: PartKind;
  bits?: BitField[];
}

export interface ZstdFrame {
  kind: 'Zstandard' | 'Skippable' | 'Unidentified';
  start: number;
  parts: ZstdPart[];
  blockCount: number;
}

export interface ZstdData {
  frames: ZstdFrame[];
}

function bitField(key: string, value: string, start: number, high: number, low = high): BitField {
  return {
    key, value, high, low,
    offset: start + (low >> 3),
    length: (high >> 3) - (low >> 3) + 1,
  };
}

function describeBits(part: ZstdPart, bits: BitField[]) {
  part.bits = bits;
  part.fields = bits;
}

export function parseZstd(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const frames: ZstdFrame[] = [];
  const regions: ZstdPart[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  let pos = 0;
  let frame: ZstdFrame;

  function report(
    code: string,
    message: string,
    start: number,
    end: number,
    severity: FormatDiagnostic['severity'] = 'error',
  ) {
    // When a required field is entirely absent, point at the last available byte.
    const range = bytes.length ? { start: Math.min(start, bytes.length - 1), end } : {};
    diagnostics.push({ severity, code, message, ...range });
  }

  function read(kind: PartKind, size: number): ZstdPart | undefined {
    const [name, category, colorIndex] = parts[kind];
    const start = pos;
    pos += Math.min(size, bytes.length - pos);
    const available = pos - start;
    const part: ZstdPart = {
      kind, name, category, colorIndex, start, end: pos - 1,
      id: `zstd-${start}`,
      summary: `${available} stored bytes.`,
    };
    if (available > 0) {
      frame.parts.push(part);
      regions.push(part);
    }
    if (available < size) {
      part.summary = `Incomplete ${name.toLowerCase()} field. Expected ${size} bytes, found ${available}.`;
      report('TRUNCATED_FIELD', part.summary, start, pos - 1);
      return undefined;
    }
    return part;
  }

  function leaveRemainder(reason: string) {
    if (pos < bytes.length) {
      const tail = read('remainder', bytes.length - pos)!;
      tail.summary = reason;
    }
  }

  function withinBudget(): boolean {
    if (regions.length < REGION_BUDGET || pos === bytes.length) return true;
    const reason = 'Inspection stopped at the region limit for this stream.';
    report('INSPECTION_LIMIT', reason, pos, bytes.length - 1, 'warning');
    leaveRemainder(reason);
    return false;
  }

  function unsigned(part: ZstdPart): bigint {
    let value = 0n;
    for (let i = part.end; i >= part.start; i--) {
      value = (value << 8n) | BigInt(bytes[i]);
    }
    return value;
  }

  function scalar(part: ZstdPart, key: string, value: string) {
    part.fields = [{ key, value, offset: part.start, length: part.end - part.start + 1 }];
    part.summary = value;
  }

  function readSkippable() {
    const length = read('skipSize', 4);
    if (!length) return;
    const size = view.getUint32(length.start, true);
    scalar(length, 'User data size', `${size} bytes`);
    if (size > 0) {
      const data = read('skipData', size);
      if (data) data.summary = `${size} user bytes skipped during decompression.`;
    }
  }

  function readStandard() {
    const descriptor = read('descriptor', 1);
    if (!descriptor) return;
    const d = bytes[descriptor.start];
    const single = Boolean(d & 0x20);
    const hasChecksum = Boolean(d & 4);
    const sizeWidth = [single ? 1 : 0, 2, 4, 8][d >> 6];
    const dictWidth = [0, 1, 2, 4][d & 3];
    const at = descriptor.start;
    describeBits(descriptor, [
      bitField('Content size', `${sizeWidth}-byte field`, at, 7, 6),
      bitField('Single segment', single ? 'Yes' : 'No', at, 5),
      bitField('Unused', String((d >> 4) & 1), at, 4),
      bitField('Reserved', String((d >> 3) & 1), at, 3),
      bitField('Checksum', hasChecksum ? 'Present' : 'Absent', at, 2),
      bitField('Dictionary ID', `${dictWidth}-byte field`, at, 1, 0),
    ]);
    descriptor.summary = single
      ? 'Single segment. Content size determines the window.'
      : 'Explicit window descriptor follows.';
    if (d & 8) {
      report('RESERVED_DESCRIPTOR_BIT', 'Reserved frame descriptor bit 3 is set.', at, at);
      leaveRemainder('Frame layout is unknown after the reserved descriptor bit.');
      return;
    }

    let windowSize = 0n;
    if (!single) {
      const window = read('window', 1);
      if (!window) return;
      const w = bytes[window.start];
      const exponent = w >> 3;
      const mantissa = w & 7;
      const base = 2 ** (10 + exponent);
      windowSize = BigInt(base + base / 8 * mantissa);
      describeBits(window, [
        bitField('Exponent', String(exponent), window.start, 7, 3),
        bitField('Mantissa', String(mantissa), window.start, 2, 0),
      ]);
      window.summary = `${windowSize}-byte decoding window.`;
    }

    if (dictWidth) {
      const dictionary = read('dictionary', dictWidth);
      if (!dictionary) return;
      scalar(dictionary, 'Dictionary ID', unsigned(dictionary).toString());
    }
    let contentSize: bigint | undefined;
    let sizeField: ZstdPart | undefined;
    if (sizeWidth) {
      sizeField = read('contentSize', sizeWidth);
      if (!sizeField) return;
      contentSize = unsigned(sizeField) + (sizeWidth === 2 ? 256n : 0n);
      scalar(sizeField, 'Decompressed content size', `${contentSize} bytes`);
      if (single) windowSize = contentSize;
    }

    const blockLimit = windowSize < BigInt(MAX_BLOCK_SIZE) ? Number(windowSize) : MAX_BLOCK_SIZE;
    let knownOutput = 0n;
    let hasCompressedBlock = false;
    while (true) {
      if (!withinBudget()) return;
      const header = read('block', 3);
      if (!header) return;
      const word = view.getUint16(header.start, true) + bytes[header.end] * 65536;
      const type = (word >> 1) & 3;
      const name = ['Raw', 'RLE', 'Compressed', 'Reserved'][type];
      const size = word >>> 3;
      const last = Boolean(word & 1);
      frame.blockCount++;
      header.name = `Block ${frame.blockCount} · ${name}`;
      const unit = type === 1 ? 'repetitions' : 'stored bytes';
      header.summary = `${last ? 'Final' : 'Non-final'} block · ${size} ${unit}.`;
      describeBits(header, [
        bitField('Block size', String(size), header.start, 23, 3),
        bitField('Block type', name, header.start, 2, 1),
        bitField('Last block', last ? 'Yes' : 'No', header.start, 0),
      ]);
      if (type === 3) {
        report('RESERVED_BLOCK_TYPE', 'Block type 3 is reserved. Its payload length is unknown.', header.start, header.start);
        leaveRemainder('Unknown block layout.');
        return;
      }
      if (size > blockLimit) {
        report('BLOCK_SIZE_LIMIT', `Block size ${size} exceeds the frame limit of ${blockLimit} bytes.`, header.start, header.end);
      }
      const kind = (['raw', 'rle', 'compressed'] as const)[type];
      const stored = type === 1 ? 1 : size;
      if (stored > 0) {
        const payload = read(kind, stored);
        if (!payload) return;
        if (kind === 'rle') {
          scalar(payload, 'Regenerated run', `${hexOffset(bytes[payload.start], 2)} repeated ${size} times`);
        }
      }
      if (kind === 'compressed') {
        hasCompressedBlock = true;
        if (size < 2) {
          report('SHORT_COMPRESSED_BLOCK', 'Compressed blocks need a literals header and a sequences section.', header.start, header.end);
        }
      } else {
        knownOutput += BigInt(size);
      }
      if (last) break;
    }

    if (sizeField && contentSize !== undefined &&
        (knownOutput > contentSize || (!hasCompressedBlock && knownOutput !== contentSize))) {
      const output = hasCompressedBlock ? `at least ${knownOutput}` : String(knownOutput);
      report(
        'CONTENT_SIZE_MISMATCH',
        `Block output is ${output} bytes. The frame declares ${contentSize}.`,
        sizeField.start,
        sizeField.end,
      );
    }
    if (hasChecksum) {
      const checksum = read('checksum', 4);
      if (!checksum) return;
      const value = hexOffset(view.getUint32(checksum.start, true), 8);
      scalar(checksum, 'Stored checksum', value);
      checksum.summary = `${value} · low 32 bits of XXH64 over decompressed content (seed 0).`;
    }
  }

  if (!bytes.length) report('EMPTY_INPUT', 'Expected a four-byte Zstandard or skippable magic number.', 0, 0);
  while (pos < bytes.length) {
    frame = { kind: 'Unidentified', start: pos, blockCount: 0, parts: [] };
    frames.push(frame);
    if (!withinBudget()) break;
    const signature = read('magic', 4);
    if (!signature) break;
    const magic = view.getUint32(signature.start, true);
    if (magic === MAGIC) {
      frame.kind = 'Zstandard';
      scalar(signature, 'Zstandard magic', hexOffset(magic, 8));
      readStandard();
    } else if (isSkippable(magic)) {
      frame.kind = 'Skippable';
      scalar(signature, `Skippable variant ${magic - SKIPPABLE_BASE}`, hexOffset(magic, 8));
      readSkippable();
    } else {
      scalar(signature, 'Unrecognized magic', hexOffset(magic, 8));
      report('BAD_MAGIC', 'Expected a Zstandard or skippable frame at this boundary.', signature.start, signature.end);
      leaveRemainder('Unrecognized frame signature.');
    }
  }

  const totals = new Map<PartKind, BloatSlice>();
  for (const region of regions) {
    const size = region.end - region.start + 1;
    const total = totals.get(region.kind);
    if (total) {
      total.bytes += size;
    } else {
      totals.set(region.kind, {
        label: parts[region.kind][0],
        bytes: size,
        colorIndex: region.colorIndex,
        regionId: region.id,
      });
    }
  }
  const frameCount = frames.filter(f => f.kind !== 'Unidentified').length;
  const blockCount = frames.reduce((sum, f) => sum + f.blockCount, 0);
  return {
    formatId: 'zstd',
    formatName: 'Zstandard Frame',
    summary: [
      `${frameCount} recognized frame${frameCount === 1 ? '' : 's'}`,
      `${blockCount} block header${blockCount === 1 ? '' : 's'}`,
      `${bytes.length} stored bytes`,
    ].join(' · '),
    regions,
    diagnostics,
    bloat: Array.from(totals.values()),
    data: { frames } satisfies ZstdData,
  };
}
