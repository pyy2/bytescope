import type { ByteRegion, ParsedFile } from '../../core/types';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;

function signature(view: DataView, at: number, expected: number) {
  return at >= 0 && at + 4 <= view.byteLength && view.getUint32(at, true) === expected;
}

function findEnd(view: DataView) {
  for (let at = view.byteLength - 22; at >= 0; at--) {
    if (signature(view, at, END) && at + 22 + view.getUint16(at + 20, true) <= view.byteLength) {
      return at;
    }
  }
  return -1;
}

export function detectZip(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  return signature(view, 0, LOCAL) || findEnd(view) >= 0;
}

export function parseZip(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const parsed: ParsedFile = {
    formatId: 'zip', formatName: 'ZIP Archive', summary: 'Incomplete archive',
    regions: [], diagnostics: [], bloat: [],
  };
  function warn(code: string, message: string, start: number, end = start) {
    parsed.diagnostics.push({ severity: 'warning', code, message,
      ...(bytes.length ? { start, end } : {}) });
  }
  function region(start: number, stop: number, name: string, category: ByteRegion['category'],
    colorIndex: ByteRegion['colorIndex'], summary: string, fields?: ByteRegion['fields']) {
    if (stop <= start) return;
    parsed.regions.push({ id: category + '-' + start, start, end: stop - 1,
      name, category, colorIndex, summary, fields });
  }
  const end = findEnd(view);
  if (end < 0) {
    warn('missing-eocd', 'End of central directory missing or incomplete.', Math.max(0, bytes.length - 1));
    return parsed;
  }
  const stop = end + 22 + u16(end + 20);
  const count = u16(end + 10);
  const size = u32(end + 12);
  const offset = u32(end + 16);
  const field = (key: string, value: number, at: number, length: number) =>
    ({ key, value: String(value), offset: at, length });
  region(end, stop, 'End of central directory', 'trailer', 5, count + ' directory entries', [
    field('Entries', count, end + 10, 2), field('Directory size', size, end + 12, 4),
    field('Directory offset', offset, end + 16, 4),
  ]);
  if (stop < bytes.length) {
    region(stop, bytes.length, 'Suffix', 'padding', 8, 'Bytes following the archive comment');
    warn('suffix', 'Appended data after EOCD.', stop, bytes.length - 1);
  }
  const directory = end - size;
  const base = directory - offset;
  if (base < 0 || u16(end + 4) || u16(end + 6) || count !== u16(end + 8)) {
    warn('directory-layout', 'Invalid directory offsets or unsupported multipart archive.', end + 4);
    return parsed;
  }
  let first = directory;
  let cursor = directory;
  let entries = 0;
  const seen = new Set<number>();
  const decoder = new TextDecoder();
  while (entries < count && cursor + 46 <= end && signature(view, cursor, CENTRAL)) {
    const nameLength = u16(cursor + 28);
    const next = cursor + 46 + nameLength + u16(cursor + 30) + u16(cursor + 32);
    if (next > end) break;
    const name = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + Math.min(nameLength, 512)));
    const packed = u32(cursor + 20);
    const expanded = u32(cursor + 24);
    const local = base + u32(cursor + 42);
    region(cursor, next, 'Directory · ' + name, 'index', 4, 'Points to local header at ' + local, [
      field('Method', u16(cursor + 10), cursor + 10, 2),
      field('Compressed size', packed, cursor + 20, 4),
      field('Uncompressed size', expanded, cursor + 24, 4),
      field('Local offset', local - base, cursor + 42, 4),
    ]);
    if (expanded > 1000 * packed) {
      warn('compression-ratio', 'Possible ZIP bomb. Declared expansion exceeds 1000×.', cursor + 20, cursor + 27);
    }
    if (local + 30 <= directory && signature(view, local, LOCAL) && !seen.has(local)) {
      seen.add(local);
      first = Math.min(first, local);
      const data = local + 30 + u16(local + 26) + u16(local + 28);
      region(local, Math.min(directory, data), 'Local header · ' + name, 'header', 1, name, [
        field('Flags', u16(local + 6), local + 6, 2),
        field('Method', u16(local + 8), local + 8, 2),
      ]);
      if (data + packed > directory) warn('entry-length', 'Entry extends into directory.', local + 26);
      region(data, Math.min(directory, data + packed), name, 'payload', 3, packed + ' stored bytes');
    } else {
      warn('local-offset', 'Missing or duplicate local header.', cursor + 42);
    }
    cursor = next;
    entries++;
  }
  if (entries !== count || cursor !== end) {
    warn('directory-length', 'Directory records disagree with EOCD.', cursor);
  } else if (first > 0 && (seen.size || !count)) {
    region(0, first, 'Prefix', 'padding', 8, 'Bytes preceding the first indexed record');
    warn('prefix', 'Leading data may indicate a wrapped or polyglot archive.', 0, first - 1);
  }
  parsed.regions.sort((a, b) => a.start - b.start);
  parsed.summary = entries + ' central directory entries';
  parsed.bloat = parsed.regions.map(r => ({
    label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
  }));
  return parsed;
}
