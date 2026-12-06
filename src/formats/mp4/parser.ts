import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

export interface Mp4Atom {
  type: string;
  start: number;
  end: number;
  size: number;
  depth: number;
  region: ByteRegion;
  parent: Mp4Atom | null;
}

export interface Mp4Data {
  atoms: Mp4Atom[];
  layout: 'moov before mdat' | 'moov after mdat' | 'Undetermined';
}

const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf', 'udta', 'mvex', 'moof', 'traf']);
const clocks = new Set(['mvhd', 'tkhd', 'mdhd']);
const counted = new Set(['stsd', 'dref']);
const columns = new Map([
  ['stts', ['Sample count', 'Sample delta']],
  ['stsc', ['First chunk', 'Samples per chunk', 'Description index']],
  ['stsz', ['Sample size']],
  ['stco', ['Chunk offset']],
  ['co64', ['Chunk offset']],
  ['stss', ['Sync sample']],
]);
const fourCC = (b: Uint8Array, p: number) => String.fromCharCode(b[p], b[p + 1], b[p + 2], b[p + 3]);

export function detectMp4(bytes: Uint8Array, _fileName?: string): boolean {
  if (bytes.length < 16 || fourCC(bytes, 4) !== 'ftyp') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const short = view.getUint32(0);
  const header = short === 1 ? 16 : 8;
  const size = short === 1 ? Number(view.getBigUint64(8)) : short || bytes.length;
  return size >= header + 8 && size <= bytes.length && (size - header) % 4 === 0
    && /^[ -~]{4}$/.test(fourCC(bytes, header));
}

function appearance(type: string): Pick<ByteRegion, 'colorIndex' | 'category'> {
  if (type === 'ftyp') return { colorIndex: 1, category: 'header' };
  if (type === 'mdat') return { colorIndex: 5, category: 'payload' };
  if (type === 'free' || type === 'skip') return { colorIndex: 8, category: 'padding' };
  if (type === 'stbl' || columns.has(type) || type === 'stsd') return { colorIndex: 4, category: 'index' };
  return { colorIndex: containers.has(type) ? 2 : 3, category: 'metadata' };
}

export function parseMp4(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const atoms: Mp4Atom[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const timedSamples = new Map<ByteRegion, number>();
  const u32 = (p: number) => view.getUint32(p);
  const uint = (p: number, width: number) => width === 8 ? view.getBigUint64(p) : BigInt(u32(p));

  function report(code: string, message: string, start: number, end: number, severity: 'error' | 'warning' = 'error') {
    diagnostics.push({ severity, code, message, start, end });
  }

  // All offsets below are relative to the payload. A decoder must prove its
  // layout fits this box before reading, even if the next sibling has bytes.
  function decode(atom: Mp4Atom, base: number) {
    const { type, end, region } = atom;
    const length = end + 1 - base;
    const field = (key: string, value: string | number | bigint, pos: number, width: number) => {
      region.fields!.push({ key, value: String(value), offset: base + pos, length: width });
    };
    const requireBytes = (n: number) => {
      if (length >= n) return true;
      report('SHORT_PAYLOAD', `${type} needs ${n} payload bytes, found ${length}.`, atom.start, end);
      return false;
    };

    if (type === 'ftyp') {
      if (!requireBytes(8)) return;
      field('Major brand', fourCC(bytes, base), 0, 4);
      field('Minor version', u32(base + 4), 4, 4);
      const brands = Math.floor((length - 8) / 4);
      for (let i = 0; i < Math.min(brands, 16); i++) {
        field(`Compatible brand ${i + 1}`, fourCC(bytes, base + 8 + 4 * i), 8 + 4 * i, 4);
      }
      if (length % 4) report('PARTIAL_BRAND', 'Incomplete compatible brand.', end + 1 - length % 4, end);
      region.summary = `${fourCC(bytes, base)} · ${brands} compatible brands`;
      return;
    }
    if (type === 'mp4a' && atom.parent?.type === 'stsd') {
      if (!requireBytes(28)) return;
      field('Data reference', view.getUint16(base + 6), 6, 2);
      if (view.getUint16(base + 8) === 0) field('Sample rate', u32(base + 24) / 65536, 24, 4);
      return;
    }

    const names = columns.get(type);
    if (!clocks.has(type) && type !== 'hdlr' && !counted.has(type) && !names) return;
    if (!requireBytes(4)) return;
    const version = bytes[base];
    field('Version', version, 0, 1);
    field('Flags', '0x' + (u32(base) & 0xffffff).toString(16).padStart(6, '0'), 1, 3);
    if (version > (clocks.has(type) ? 1 : 0)) {
      report('UNKNOWN_VERSION', `Unsupported ${type} version ${version}.`, base, base, 'warning');
      return;
    }
    if (clocks.has(type)) {
      const width = version ? 8 : 4;
      const tail = version * 12;
      const minimum = type === 'mvhd' ? 100 : type === 'tkhd' ? 84 : 24;
      if (!requireBytes(minimum + tail)) return;
      field('Creation time (1904 epoch)', uint(base + 4, width), 4, width);
      field('Modification time (1904 epoch)', uint(base + 4 + width, width), 4 + width, width);
      const pos = 4 + width * 2;
      const track = type === 'tkhd';
      const value = u32(base + pos);
      field(track ? 'Track ID' : 'Timescale', value, pos, 4);
      const durationPos = pos + (track ? 8 : 4);
      const ticks = uint(base + durationPos, width);
      const unknown = ticks === (1n << BigInt(width * 8)) - 1n;
      field('Duration (ticks)', unknown ? 'Unknown' : ticks, durationPos, width);
      if (!track && !value) report('ZERO_TIMESCALE', `${type} clock has zero ticks per second.`, base + pos, base + pos + 3);
      if (!track && value && !unknown) region.summary = `${Number(ticks) / value} s · ${value} ticks/s`;
      if (type === 'mvhd') {
        field('Playback rate', view.getInt32(base + 20 + tail) / 65536, 20 + tail, 4);
        field('Next track ID', u32(base + 96 + tail), 96 + tail, 4);
      } else if (track) {
        field('Width', u32(base + 76 + tail) / 65536, 76 + tail, 4);
        field('Height', u32(base + 80 + tail) / 65536, 80 + tail, 4);
      } else {
        const packed = view.getUint16(base + 20 + tail);
        const language = [10, 5, 0].map(shift => ((packed >> shift) & 31) + 96);
        field('Language', packed < 0x400 ? packed : String.fromCharCode(...language), 20 + tail, 2);
      }
    } else if (type === 'hdlr') {
      if (!requireBytes(24)) return;
      field('Handler type', fourCC(bytes, base + 8), 8, 4);
    } else {
      const sizes = type === 'stsz';
      const prefix = sizes ? 12 : 8;
      if (!requireBytes(prefix)) return;
      const count = u32(base + prefix - 4);
      field(sizes ? 'Sample count' : 'Entry count', count, prefix - 4, 4);
      if (counted.has(type)) {
        region.children = walk(base + prefix, end + 1, atom);
        if (region.children.length !== count) {
          report('ENTRY_COUNT', `${type} declares ${count} entries, found ${region.children.length}.`, base + 4, base + 7);
        }
        return;
      }
      if (!names) return;
      if (sizes) {
        const fixed = u32(base + 4);
        field('Default sample size', fixed, 4, 4);
        if (fixed) return;
      }
      const width = type === 'co64' ? 8 : 4;
      const stride = width * names.length;
      const available = Math.floor((length - prefix) / stride);
      if (count > available) {
        report('SHORT_TABLE', `${type} declares ${count} rows, only ${available} fit.`, base + prefix - 4, base + prefix - 1);
      }
      // Cross-check complete timing tables within a bounded inspection budget.
      if (type === 'stts' && count <= available && count <= 65536) {
        let samples = 0;
        for (let i = 0; i < count; i++) samples += u32(base + prefix + i * stride);
        timedSamples.set(region, samples);
      }
      for (let i = 0; i < Math.min(count, available, 4); i++) {
        names.forEach((name, j) => {
          const pos = prefix + i * stride + j * width;
          field(`${name} [${i + 1}]`, uint(base + pos, width), pos, width);
        });
      }
    }
  }

  function walk(start: number, limit: number, parent: Mp4Atom | null): ByteRegion[] {
    const regions: ByteRegion[] = [];
    const depth = parent ? parent.depth + 1 : 0;
    for (let p = start; p < limit;) {
      if (atoms.length >= 5000 || depth > 32) {
        report('ATOM_LIMIT', 'Atom inspection limit reached.', p, limit - 1, 'warning');
        break;
      }
      if (limit - p < 8) {
        report('TRAILING_BYTES', 'Incomplete atom header.', p, limit - 1);
        break;
      }
      const short = u32(p);
      const type = fourCC(bytes, p + 4);
      const header = (short === 1 ? 16 : 8) + (type === 'uuid' ? 16 : 0);
      if (header > limit - p) {
        report('TRUNCATED_ATOM', `${type} header is incomplete.`, p, limit - 1);
        break;
      }
      const declared = short === 1 ? view.getBigUint64(p + 8) : BigInt(short || bytes.length - p);
      const sizePos = short === 1 ? p + 8 : p;
      const sizeWidth = short === 1 ? 8 : 4;
      if (declared < header) {
        report('INVALID_ATOM_SIZE', `${type} size ${declared} is smaller than its header.`, sizePos, sizePos + sizeWidth - 1);
        break;
      }
      const truncated = declared > limit - p;
      const size = truncated ? limit - p : Number(declared);
      const end = p + size - 1;
      if (truncated) report('TRUNCATED_ATOM', `${type} declares ${declared} bytes, only ${size} fit.`, p, end);
      const fields: DecodedField[] = [
        { key: 'Type', value: type, offset: p + 4, length: 4 },
        { key: 'Size', value: short ? String(declared) : 'To end of file', offset: sizePos, length: sizeWidth },
      ];
      const region: ByteRegion = {
        id: `atom-${atoms.length}`, name: type, start: p, end, ...appearance(type), fields,
        summary: `${type} · ${size} bytes`,
      };
      const atom = { type, start: p, end, size, depth, parent, region };
      atoms.push(atom);
      regions.push(region);
      if (containers.has(type)) {
        region.children = walk(p + header, end + 1, atom);
        if (type === 'stbl') checkSampleCounts(region.children);
      } else {
        decode(atom, p + header);
      }
      p = end + 1;
    }
    return regions;
  }

  function checkSampleCounts(children: ByteRegion[]) {
    const timing = children.find(r => r.name === 'stts');
    const sizeCount = children.find(r => r.name === 'stsz')?.fields?.find(f => f.key === 'Sample count');
    const total = timing && timedSamples.get(timing);
    if (total !== undefined && sizeCount?.offset !== undefined && total !== Number(sizeCount.value)) {
      report('SAMPLE_COUNT_MISMATCH', `stts covers ${total} samples, stsz declares ${sizeCount.value}.`,
        sizeCount.offset, sizeCount.offset + 3);
    }
  }

  const regions = walk(0, bytes.length, null);
  if (!bytes.length) diagnostics.push({ severity: 'error', code: 'EMPTY_FILE', message: 'No atom header is present.' });
  const moov = regions.find(r => r.name === 'moov');
  const mdat = regions.find(r => r.name === 'mdat');
  let layout: Mp4Data['layout'] = 'Undetermined';
  if (moov && mdat) {
    layout = moov.start < mdat.start ? 'moov before mdat' : 'moov after mdat';
    if (moov.start > mdat.start) {
      report('MOOV_AFTER_MDAT', 'Movie metadata follows media data. Progressive playback may require a seek.',
        moov.start, moov.end, 'warning');
    }
  }
  const bloat = regions.map(r => ({
    label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
  }));
  return {
    formatId: 'mp4', formatName: 'MP4 / ISO BMFF', regions, diagnostics, bloat,
    summary: `${atoms.length} atoms · ${bytes.length} bytes · fast-start order: ${layout}.`,
    data: { atoms, layout } satisfies Mp4Data,
  };
}
