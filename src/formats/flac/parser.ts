import type {
  ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile, RegionCategory,
} from '../../core/types';
import { hex2 } from '../../core/rangeIndex';

interface StreamInfo {
  minFrameBytes: number;
  sampleRate: number;
  channels: number;
  bitDepth: number;
  totalSamples: number;
  md5: string;
}

interface SeekPoint {
  regionId: string;
  start: number;
  sample: bigint;
  relativeOffset: bigint;
  samples: number;
}

export interface FrameHeader {
  region: ByteRegion;
  number: number;
  variable: boolean;
  storedCrc: number;
  computedCrc: number;
}

export interface FlacData {
  streamInfo?: StreamInfo;
  seekPoints: SeekPoint[];
  audioStart?: number;
  frames: FrameHeader[];
}

interface Context {
  bytes: Uint8Array;
  view: DataView;
  data: FlacData;
  diagnostics: FormatDiagnostic[];
  entriesLeft: number;
}

const MAGIC = [0x66, 0x4c, 0x61, 0x43];
const BLOCK_NAMES = ['STREAMINFO', 'PADDING', 'APPLICATION', 'SEEKTABLE', 'VORBIS_COMMENT', 'CUESHEET', 'PICTURE'];
const BLOCK_COLORS: ColorIndex[] = [2, 8, 7, 3, 4, 6, 5];
const decoder = new TextDecoder();
const MAX_FRAMES = 512;
const MAX_SCAN_BYTES = 16 * 1024 * 1024;

export function detectFlac(bytes: Uint8Array, _fileName?: string): boolean {
  return MAGIC.every((octet, i) => bytes[i] === octet);
}

function report(ctx: Context, code: string, message: string, start: number, end = start,
  severity: FormatDiagnostic['severity'] = 'error') {
  if (ctx.diagnostics.length >= 128) return;
  const last = ctx.bytes.length - 1;
  const range = last < 0 ? {} : { start: Math.min(start, last), end: Math.min(end, last) };
  ctx.diagnostics.push({ code, severity, message, ...range });
}

function field(key: string, value: string | number | bigint, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

function u24(bytes: Uint8Array, pos: number) {
  return bytes[pos] * 65536 + bytes[pos + 1] * 256 + bytes[pos + 2];
}

function readInfo(ctx: Context, block: ByteRegion) {
  const { bytes, view } = ctx;
  const p = block.start + 4;
  if (block.end - p + 1 !== 34) {
    report(ctx, 'STREAMINFO_SIZE', 'STREAMINFO requires exactly 34 payload bytes.', block.start + 1, block.start + 3);
    return;
  }
  const minBlock = view.getUint16(p);
  const maxBlock = view.getUint16(p + 2);
  const minFrame = u24(bytes, p + 4);
  const maxFrame = u24(bytes, p + 7);
  const sampleRate = u24(bytes, p + 10) >>> 4;
  const channels = ((bytes[p + 12] >>> 1) & 7) + 1;
  const bitDepth = ((view.getUint16(p + 12) >>> 4) & 31) + 1;
  const totalSamples = (bytes[p + 13] & 15) * 2 ** 32 + view.getUint32(p + 14);
  const md5 = Array.from(bytes.subarray(p + 18, p + 34), b => hex2(b).toLowerCase()).join('');
  ctx.data.streamInfo ??= { minFrameBytes: minFrame, sampleRate, channels, bitDepth, totalSamples, md5 };
  block.summary = `${sampleRate} Hz · ${channels} ch · ${bitDepth}-bit`;
  block.fields!.push(
    field('Minimum block size', minBlock, p, 2),
    field('Maximum block size', maxBlock, p + 2, 2),
    field('Minimum frame bytes', minFrame || 'Unknown', p + 4, 3),
    field('Maximum frame bytes', maxFrame || 'Unknown', p + 7, 3),
    field('Sample rate', sampleRate, p + 10, 3),
    field('Channels', channels, p + 12, 1),
    field('Bits per sample', bitDepth, p + 12, 2),
    field('Total samples', totalSamples || 'Unknown', p + 13, 5),
    field('PCM MD5', /^0+$/.test(md5) ? 'Unspecified' : md5, p + 18, 16),
  );
  if (minBlock < 16 || maxBlock < minBlock) {
    report(ctx, 'BLOCK_SIZE_RANGE', 'Invalid STREAMINFO block size range.', p, p + 3);
  }
  if (minFrame && maxFrame && minFrame > maxFrame) {
    report(ctx, 'FRAME_SIZE_RANGE', 'Minimum frame size exceeds the maximum.', p + 4, p + 9);
  }
  if (bitDepth < 4) report(ctx, 'BIT_DEPTH', 'FLAC requires at least 4 bits per sample.', p + 12, p + 13);
}

// Bound variable-length fields by the enclosing metadata block, even if another block follows.
class BlockReader {
  pos: number;
  constructor(readonly ctx: Context, readonly block: ByteRegion) {
    this.pos = block.start + 4;
  }

  take(length: number, label: string): number | undefined {
    const start = this.pos;
    if (start + length > this.block.end + 1) {
      report(this.ctx, 'FIELD_OVERRUN', `${label} exceeds the ${this.block.name} payload.`,
        Math.min(start, this.block.end), this.block.end);
      return;
    }
    this.pos += length;
    return start;
  }

  uint32(key: string, littleEndian = false): number | undefined {
    const p = this.take(4, key);
    if (p === undefined) return;
    const value = this.ctx.view.getUint32(p, littleEndian);
    this.block.fields!.push(field(key, value, p, 4));
    return value;
  }

  string(key: string, littleEndian = false): string | undefined {
    const p = this.take(4, key + ' length');
    if (p === undefined) return;
    const length = this.ctx.view.getUint32(p, littleEndian);
    const start = this.take(length, key);
    if (start === undefined) return;
    const text = decoder.decode(this.ctx.bytes.subarray(start, start + Math.min(length, 512)))
      + (length > 512 ? '…' : '');
    this.block.fields!.push(field(key, text, length ? start : p, length || 4));
    return text;
  }

  finish() {
    if (this.pos <= this.block.end) {
      report(this.ctx, 'EXTRA_METADATA', `Extra bytes follow the ${this.block.name} fields.`,
        this.pos, this.block.end, 'warning');
    }
  }
}

function allowEntry(ctx: Context, block: ByteRegion, pos: number): boolean {
  if (ctx.entriesLeft > 0) {
    ctx.entriesLeft--;
    return true;
  }
  report(ctx, 'ENTRY_LIMIT', 'Metadata entry inspection limit reached.', pos, block.end, 'info');
  return false;
}

function readTags(ctx: Context, block: ByteRegion) {
  const reader = new BlockReader(ctx, block);
  if (reader.string('Vendor', true) === undefined) return;
  const count = reader.uint32('Tag count', true);
  if (count === undefined) return;
  block.summary = `${count} Vorbis comment fields`;
  for (let i = 0; i < count; i++) {
    if (!allowEntry(ctx, block, Math.min(reader.pos, block.end))) return;
    const tag = reader.string(`Tag ${i + 1}`, true);
    if (tag === undefined) return;
  }
  reader.finish();
}

function readSeek(ctx: Context, block: ByteRegion) {
  const start = block.start + 4;
  const length = block.end + 1 - start;
  const count = Math.floor(length / 18);
  block.summary = `${count} seek points`;
  if (length % 18) {
    report(ctx, 'SEEK_SIZE', 'A seek point requires 18 bytes.', start + count * 18, block.end);
  }
  let previous = -1n;
  const placeholder = 0xffffffffffffffffn;
  for (let i = 0; i < count; i++) {
    const p = start + i * 18;
    if (!allowEntry(ctx, block, p)) break;
    const sample = ctx.view.getBigUint64(p);
    if (sample !== placeholder && sample <= previous) {
      report(ctx, 'SEEK_ORDER', 'Seek samples must increase, with placeholders last.', p, p + 7);
    }
    previous = sample;
    if (sample === placeholder) {
      block.fields!.push(field('Placeholder', 'Unused seek point', p, 18));
      continue;
    }
    const relativeOffset = ctx.view.getBigUint64(p + 8);
    const samples = ctx.view.getUint16(p + 16);
    ctx.data.seekPoints.push({ regionId: block.id, start: p, sample, relativeOffset, samples });
    block.fields!.push(field('First sample', sample, p, 8),
      field('Relative byte offset', relativeOffset, p + 8, 8), field('Frame samples', samples, p + 16, 2));
  }
}

function readPicture(ctx: Context, block: ByteRegion) {
  const reader = new BlockReader(ctx, block);
  const type = reader.uint32('Picture type');
  if (type === undefined) return;
  const mime = reader.string('Media type');
  if (mime === undefined || reader.string('Description') === undefined) return;
  const width = reader.uint32('Width');
  if (width === undefined) return;
  const height = reader.uint32('Height');
  if (height === undefined || reader.uint32('Color depth') === undefined || reader.uint32('Palette colors') === undefined) return;
  const length = reader.uint32('Picture length');
  if (length === undefined) return;
  const start = reader.take(length, 'Picture data');
  if (start === undefined) return;
  if (length) block.fields!.push(field('Picture data', `${length} bytes`, start, length));
  block.summary = `${type === 3 ? 'Front cover · ' : ''}${width} × ${height} · ${mime}`;
  reader.finish();
}

function readMetadata(ctx: Context, regions: ByteRegion[]): number | undefined {
  let pos = 4;
  const seen = new Set<number>();
  while (pos < ctx.bytes.length) {
    if (regions.length > 256) {
      report(ctx, 'BLOCK_LIMIT', 'Metadata block inspection limit reached.', pos, ctx.bytes.length - 1, 'info');
      return;
    }
    if (ctx.bytes.length - pos < 4) {
      report(ctx, 'SHORT_BLOCK_HEADER', 'Incomplete metadata block header.', pos, ctx.bytes.length - 1);
      return;
    }
    const type = ctx.bytes[pos] & 127;
    const last = (ctx.bytes[pos] & 128) !== 0;
    const length = u24(ctx.bytes, pos + 1);
    const next = pos + 4 + length;
    const name = BLOCK_NAMES[type] ?? `Reserved block ${type}`;
    const category: RegionCategory = type === 1 ? 'padding' : type === 3 ? 'index' : 'metadata';
    const block: ByteRegion = {
      id: `block-${pos}`, name, start: pos, end: Math.min(next, ctx.bytes.length) - 1,
      category, colorIndex: BLOCK_COLORS[type] ?? 8, summary: `${length} payload bytes`,
      fields: [field('Block type', type, pos, 1), field('Last metadata block', last ? 'Yes' : 'No', pos, 1),
        field('Payload length', length, pos + 1, 3)],
    };
    regions.push(block);
    if (pos === 4 && type !== 0) report(ctx, 'FIRST_BLOCK', 'The first block must be STREAMINFO.', pos);
    if ([0, 3, 4, 5].includes(type) && seen.has(type)) {
      report(ctx, 'DUPLICATE_BLOCK', `Duplicate ${name} block.`, pos);
    }
    seen.add(type);
    if (type === 127) report(ctx, 'FORBIDDEN_TYPE', 'Metadata type 127 is forbidden.', pos);
    if (next > ctx.bytes.length) {
      report(ctx, 'TRUNCATED_BLOCK', `${name} declares ${length} payload bytes and extends beyond EOF.`,
        pos + 1, pos + 3);
      return;
    }
    switch (type) {
      case 0: readInfo(ctx, block); break;
      case 3: readSeek(ctx, block); break;
      case 4: readTags(ctx, block); break;
      case 6: readPicture(ctx, block); break;
    }
    if (last) return next;
    pos = next;
  }
  report(ctx, 'MISSING_LAST_BLOCK', 'Expected another metadata block before the audio stream.', pos);
}

const SAMPLE_RATES = [0, 88200, 176400, 192000, 8000, 16000, 22050, 24000, 32000, 44100, 48000, 96000];
const DEPTHS = [0, 8, 12, 0, 16, 20, 24, 32];

function crc8(bytes: Uint8Array, start: number, stop: number) {
  let crc = 0;
  for (let i = start; i < stop; i++) {
    crc ^= bytes[i];
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc << 1) ^ ((crc & 0x80) ? 0x07 : 0)) & 255;
    }
  }
  return crc;
}

function readHeader(ctx: Context, start: number, anchored: boolean,
  followsValidFrame: (end: number) => boolean): FrameHeader | undefined {
  const { bytes, view, data } = ctx;
  function invalid(message: string, offset: number): undefined {
    if (anchored) report(ctx, 'FRAME_HEADER', message, offset);
    return undefined;
  }
  if (start + 5 > bytes.length) return invalid('Incomplete fixed portion of the frame header.', bytes.length - 1);
  const variable = bytes[start + 1] === 0xf9;
  const sizeCode = bytes[start + 2] >>> 4;
  const rateCode = bytes[start + 2] & 15;
  const layout = bytes[start + 3] >>> 4;
  const depthCode = (bytes[start + 3] >>> 1) & 7;
  if (!sizeCode || rateCode === 15) return invalid('Reserved block size or sample rate code.', start + 2);
  if (layout > 10 || depthCode === 3 || (bytes[start + 3] & 1)) {
    return invalid('Reserved channel assignment, bit depth or header bit.', start + 3);
  }

  // FLAC extends the UTF-8 integer encoding to seven octets for 36-bit sample numbers.
  const lead = bytes[start + 4];
  const width = lead < 128 ? 1 : Math.clz32((~lead & 255) << 24);
  if (lead >= 128 && (width < 2 || width > (variable ? 7 : 6))) {
    return invalid('Invalid frame/sample number prefix.', start + 4);
  }
  let pos = start + 5;
  let number = width === 1 ? lead : lead & (127 >>> width);
  for (let i = 1; i < width; i++) {
    if (pos >= bytes.length || (bytes[pos] & 0xc0) !== 0x80) {
      return invalid('Missing frame/sample number continuation byte.', pos);
    }
    number = number * 64 + (bytes[pos++] & 63);
  }
  const minimum = [0, 0, 128, 2048, 65536, 2097152, 67108864, 2147483648];
  if (number < minimum[width]) return invalid('Overlong frame/sample number.', start + 4);

  const sizeBytes = sizeCode === 6 ? 1 : sizeCode === 7 ? 2 : 0;
  const rateBytes = rateCode < 12 ? 0 : rateCode === 12 ? 1 : 2;
  const sizePos = pos;
  const ratePos = pos + sizeBytes;
  const crcPos = ratePos + rateBytes;
  if (crcPos >= bytes.length) return invalid('Incomplete frame header or missing CRC-8.', bytes.length - 1);
  let blockSize: number;
  if (sizeBytes) blockSize = 1 + (sizeBytes === 1 ? bytes[pos] : view.getUint16(pos));
  else if (sizeCode === 1) blockSize = 192;
  else blockSize = sizeCode < 6 ? 144 * 2 ** sizeCode : 2 ** sizeCode;
  if (blockSize > 65535) return invalid('Frame block size exceeds 65535 samples.', sizePos);
  let sampleRate = rateCode ? SAMPLE_RATES[rateCode] : data.streamInfo?.sampleRate;
  if (rateBytes === 1) sampleRate = bytes[ratePos] * 1000;
  if (rateBytes === 2) sampleRate = view.getUint16(ratePos) * (rateCode === 14 ? 10 : 1);
  const storedCrc = bytes[crcPos];
  const computedCrc = crc8(bytes, start, crcPos);
  if (storedCrc !== computedCrc) {
    if (!anchored && !followsValidFrame(start)) return;
    report(ctx, 'FRAME_CRC8', `Stored header CRC-8 is 0x${hex2(storedCrc)}, computed 0x${hex2(computedCrc)}.`,
      crcPos, crcPos, 'warning');
  }
  const layoutName = layout < 8 ? `${layout + 1} independent` : ['Left/side', 'Side/right', 'Mid/side'][layout - 8];
  const depth = DEPTHS[depthCode] || data.streamInfo?.bitDepth;
  const region: ByteRegion = {
    id: `header-${start}`, name: `${variable ? 'Sample' : 'Frame'} ${number} header`,
    start, end: crcPos, category: 'header', colorIndex: 6,
    summary: `${blockSize} samples · CRC-8 ${storedCrc === computedCrc ? 'matches' : 'mismatch'}`,
    fields: [
      field('Sync', `FF ${hex2(bytes[start + 1])}`, start, 2),
      field('Blocking strategy', variable ? 'Variable' : 'Fixed', start + 1, 1),
      field('Block size', blockSize, sizeBytes ? sizePos : start + 2, sizeBytes || 1),
      field('Sample rate', sampleRate ?? 'From STREAMINFO', rateBytes ? ratePos : start + 2, rateBytes || 1),
      field('Channel assignment', layoutName, start + 3, 1),
      field('Bits per sample', depth ?? 'From STREAMINFO', start + 3, 1),
      field(variable ? 'Sample number' : 'Frame number', number, start + 4, width),
      field('Header CRC-8', `0x${hex2(storedCrc)}`, crcPos, 1),
    ],
  };
  return { region, number, variable, storedCrc, computedCrc };
}

function hasSync(bytes: Uint8Array, p: number) {
  return bytes[p] === 255 && (bytes[p + 1] & 0xfe) === 0xf8;
}

function inspectAudio(ctx: Context, regions: ByteRegion[], start: number) {
  const { bytes, data } = ctx;
  data.audioStart = start;
  const anchors = new Set([start]);
  for (const point of data.seekPoints) {
    if (point.relativeOffset >= BigInt(bytes.length - start)) {
      report(ctx, 'SEEK_OFFSET', 'Seek offset points beyond the audio stream.', point.start + 8, point.start + 15);
      continue;
    }
    const target = start + Number(point.relativeOffset);
    if (hasSync(bytes, target)) anchors.add(target);
    else report(ctx, 'SEEK_SYNC', 'Seek target lacks a FLAC frame sync code.', point.start + 8, point.start + 15);
  }
  if (start === bytes.length) {
    report(ctx, 'MISSING_AUDIO', 'No audio follows the last metadata block.', start - 1);
    return;
  }
  if (!hasSync(bytes, start)) {
    report(ctx, 'FRAME_SYNC', 'Expected FF F8 or FF F9 at the first audio byte.', start, start + 1);
  }
  const stop = Math.min(bytes.length, start + MAX_SCAN_BYTES);
  let pos = start;
  let candidates = 0;

  // A bad header CRC inside compressed audio can be an accidental sync pattern.
  // The preceding frame (including its CRC-16 footer) has zero remainder at a
  // genuine boundary. Advance lazily so repeated candidates never rescan data.
  let checkedTo = start;
  let remainder = 0;
  function followsValidFrame(end: number): boolean {
    const previous = data.frames.at(-1);
    if (!previous || end < previous.region.end + 5) return false;
    while (checkedTo < end) {
      remainder ^= bytes[checkedTo++] << 8;
      for (let bit = 0; bit < 8; bit++) {
        remainder = ((remainder << 1) ^ ((remainder & 0x8000) ? 0x8005 : 0)) & 0xffff;
      }
    }
    return remainder === 0;
  }
  while (pos < stop && data.frames.length < MAX_FRAMES && candidates < 65536) {
    if (hasSync(bytes, pos)) {
      candidates++;
      const header = readHeader(ctx, pos, anchors.has(pos), followsValidFrame);
      if (header) {
        checkedTo = pos;
        remainder = 0;
        data.frames.push(header);
        pos = header.region.end;
      }
    }
    pos++;
  }
  if (pos < bytes.length) {
    report(ctx, 'FRAME_SCAN_LIMIT', 'Frame header inspection stopped at the preview limit.', pos, bytes.length - 1, 'info');
  }
  const lastHeader = data.frames.at(-1);
  if (lastHeader) {
    const header = lastHeader.region;
    const minimumSize = Math.max(header.end - header.start + 5, data.streamInfo?.minFrameBytes ?? 0);
    if (bytes.length - header.start < minimumSize) {
      report(ctx, 'SHORT_FRAME', `Final frame is shorter than its minimum of ${minimumSize} bytes.`,
        header.start, bytes.length - 1);
    }
  }
  regions.push({
    id: 'audio', name: 'Audio frames', category: 'payload', colorIndex: 6, start, end: bytes.length - 1,
    summary: `${data.frames.length} frame headers inspected`, children: data.frames.map(f => f.region),
  });
}

export function parseFlac(bytes: Uint8Array): ParsedFile {
  const ctx: Context = {
    bytes, view: new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength),
    data: { seekPoints: [], frames: [] }, diagnostics: [], entriesLeft: 2048,
  };
  const regions: ByteRegion[] = [];
  if (!detectFlac(bytes)) {
    report(ctx, 'FLAC_MAGIC', 'Expected the four-byte fLaC stream marker.', 0, 3);
  } else {
    regions.push({
      id: 'marker', name: 'fLaC', category: 'header', colorIndex: 1, start: 0, end: 3,
      summary: 'Native FLAC stream marker', fields: [field('Signature', '66 4C 61 43', 0, 4)],
    });
    const audioStart = readMetadata(ctx, regions);
    if (audioStart !== undefined) inspectAudio(ctx, regions, audioStart);
  }
  const info = ctx.data.streamInfo;
  return {
    formatId: 'flac', formatName: 'FLAC Audio',
    summary: info ? `FLAC · ${info.sampleRate} Hz · ${info.bitDepth}-bit · ${info.channels} ch` : 'Incomplete FLAC stream',
    regions, diagnostics: ctx.diagnostics, data: ctx.data,
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  };
}
