import type { ByteRegion, DecodedField, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;
const DESCRIPTOR = 0x08074b50;
const MAX_MEMBERS = 4096;
const methods: Record<number, string> = {
  0: 'Stored', 8: 'DEFLATE', 9: 'Deflate64', 12: 'BZIP2', 14: 'LZMA', 93: 'Zstandard', 99: 'AES',
};
const cp437 = 'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»' +
  '░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀' +
  'αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ';
const utf8 = new TextDecoder();

export interface ZipMember {
  name: string;
  method: string;
  packed: number;
  expanded: number;
  sizesKnown: boolean;
  directory?: ByteRegion;
  local?: ByteRegion;
  payload?: ByteRegion;
  descriptor?: ByteRegion;
}

export interface ZipData {
  members: ZipMember[];
}

function signature(view: DataView, at: number, expected: number) {
  return at >= 0 && at + 4 <= view.byteLength && view.getUint32(at, true) === expected;
}

// Rebase disk-relative pointers when an intact archive has been embedded in another file.
function layout(view: DataView, end: number) {
  const start = end - view.getUint32(end + 12, true);
  return { start, base: start - view.getUint32(end + 16, true) };
}

function indexedFooter(view: DataView, at: number) {
  const { start, base } = layout(view, at);
  const count = view.getUint16(at + 10, true);
  if (!count) return at === 0 && start === 0 && base === 0 && view.getUint32(4, true) === 0 &&
    view.getUint16(8, true) === 0;
  if (base < 0 || start + 46 > at || !signature(view, start, CENTRAL)) return false;
  const local = base + view.getUint32(start + 42, true);
  return local + 30 <= start && signature(view, local, LOCAL);
}

function findFooter(view: DataView, requireIndex: boolean) {
  let fallback = -1;
  for (let at = view.byteLength - 22; at >= 0; at--) {
    if (!signature(view, at, EOCD)) continue;
    const complete = at + 22 + view.getUint16(at + 20, true) <= view.byteLength;
    if (complete && indexedFooter(view, at)) return at;
    if (!requireIndex && fallback < 0) fallback = at;
  }
  return fallback;
}

export function detectZip(bytes: Uint8Array, _fileName?: string): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return signature(view, 0, LOCAL) || findFooter(view, true) >= 0;
}

function timestamp(time: number, date: number) {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${1980 + (date >>> 9)}-${pad((date >>> 5) & 15)}-${pad(date & 31)} ` +
    `${pad(time >>> 11)}:${pad((time >>> 5) & 63)}:${pad((time & 31) * 2)}`;
}

function field(key: string, value: number | string, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

export function parseZip(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const members: ZipMember[] = [];
  const parsed: ParsedFile = {
    formatId: 'zip', formatName: 'ZIP Archive', summary: '',
    regions: [], diagnostics: [], bloat: [], data: { members } satisfies ZipData,
  };

  function warn(code: string, message: string, at: number, length = 1) {
    const start = Math.max(0, Math.min(at, bytes.length - 1));
    const end = Math.min(bytes.length - 1, start + Math.max(1, length) - 1);
    parsed.diagnostics.push({ code, message, severity: 'warning', ...(bytes.length ? { start, end } : {}) });
  }

  function region(start: number, stop: number, name: string, category: ByteRegion['category'],
    colorIndex: ByteRegion['colorIndex'], summary: string, fields?: DecodedField[]): ByteRegion {
    const record = { id: category + '-' + start, start, end: stop - 1, name, category, colorIndex, summary, fields };
    parsed.regions.push(record);
    return record;
  }

  function readText(at: number, length: number, unicode: boolean) {
    const span = bytes.subarray(at, at + Math.min(512, length));
    const value = unicode ? utf8.decode(span) : Array.from(span, b =>
      b < 128 ? String.fromCharCode(b) : cp437[b - 128]).join('');
    return length > span.length ? value + '…' : value;
  }

  function header(at: number, limit: number, central: boolean) {
    const fixed = central ? 46 : 30;
    if (at + fixed > limit) {
      warn('truncated-header', 'Fixed header is incomplete.', at, limit - at);
      return;
    }
    const common = at + (central ? 6 : 4);
    const flags = u16(common + 2);
    const methodId = u16(common + 4);
    const method = methods[methodId] ?? `Method ${methodId}`;
    const crc = u32(common + 10);
    const packed = u32(common + 14);
    const expanded = u32(common + 18);
    const nameLength = u16(common + 22);
    const extraLength = u16(common + 24);
    const commentLength = central ? u16(at + 32) : 0;
    const nameAt = at + fixed;
    const extraAt = nameAt + nameLength;
    const commentAt = extraAt + extraLength;
    const stop = commentAt + commentLength;
    if (stop > limit) {
      warn('entry-length', 'Filename, extra data or comment exceeds the record boundary.', common + 22, central ? 6 : 4);
      return;
    }
    const unicode = Boolean(flags & 0x800);
    const name = readText(nameAt, nameLength, unicode);
    const flagNames = [flags & 1 && 'encrypted', flags & 8 && 'descriptor', unicode && 'UTF-8'].filter(Boolean);
    const fields = [
      field('Signature', central ? 'PK 01 02' : 'PK 03 04', at, 4),
      field('Version needed', (u16(common) / 10).toFixed(1), common, 2),
      field('Flags', [hexOffset(flags), ...flagNames].join(' · '), common + 2, 2),
      field('Method', `${methodId} · ${method}`, common + 4, 2),
      field('DOS modified', timestamp(u16(common + 6), u16(common + 8)), common + 6, 4),
      field('CRC-32', hexOffset(crc, 8), common + 10, 4),
      field('Compressed size', packed, common + 14, 4),
      field('Uncompressed size', expanded, common + 18, 4),
      field('Filename length', nameLength, common + 22, 2),
      field('Extra length', extraLength, common + 24, 2),
    ];
    if (central) fields.push(
      field('Creator version / OS', `${(bytes[at + 4] / 10).toFixed(1)} / ${bytes[at + 5]}`, at + 4, 2),
      field('Comment length', commentLength, at + 32, 2),
      field('Start disk', u16(at + 34), at + 34, 2),
      field('Internal attributes', hexOffset(u16(at + 36)), at + 36, 2),
      field('External attributes', hexOffset(u32(at + 38), 8), at + 38, 4),
      field('Local offset', u32(at + 42), at + 42, 4),
    );
    if (nameLength) fields.push(field('Filename', name, nameAt, nameLength));
    if (commentLength) fields.push(field('File comment', readText(commentAt, commentLength, unicode), commentAt, commentLength));
    let zip64 = packed === 0xffffffff || expanded === 0xffffffff;
    for (let pos = extraAt; pos < commentAt;) {
      if (pos + 4 > commentAt || pos + 4 + u16(pos + 2) > commentAt) {
        warn('extra-length', 'Extra field overruns the declared extra area.', pos, commentAt - pos);
        break;
      }
      const tag = u16(pos);
      const length = u16(pos + 2);
      zip64 ||= tag === 1;
      if (fields.length < 64) fields.push(field('Extra ' + hexOffset(tag), length + ' data bytes', pos, length + 4));
      pos += length + 4;
    }
    const record = region(at, stop, (central ? 'Directory · ' : 'Local header · ') + name,
      central ? 'index' : 'header', central ? 4 : 1, `${method} · ${name}`, fields);
    return { record, stop, name, nameAt, nameLength, flags, method, crc, packed, expanded, zip64 };
  }

  type Header = NonNullable<ReturnType<typeof header>>;
  function readLocal(at: number, limit: number, index?: Header, member?: ZipMember) {
    const local = header(at, limit, false);
    if (!local) return;
    const entry = index ?? local;
    if (!member) {
      member = {
        name: local.name, method: local.method, packed: local.packed, expanded: local.expanded,
        sizesKnown: !local.zip64 && !(local.flags & 8),
      };
      members.push(member);
    }
    member.local = local.record;
    if (index) {
      const sameName = index.nameLength === local.nameLength &&
        bytes.subarray(local.nameAt, local.nameAt + local.nameLength).every((b, i) => b === bytes[index.nameAt + i]);
      if (!sameName) warn('name-mismatch', 'Local and indexed filenames differ.', local.nameAt, local.nameLength);
      if (local.flags !== index.flags || local.method !== index.method)
        warn('header-mismatch', 'Flags or compression method differ from the directory.', at + 6, 4);
      if (!(local.flags & 8) && (local.crc !== index.crc || local.packed !== index.packed || local.expanded !== index.expanded))
        warn('size-crc-mismatch', 'Local CRC or sizes disagree with the directory.', at + 14, 12);
    }
    if (local.zip64 || entry.zip64) {
      warn('zip64', 'Member uses ZIP64 sizes. Payload extent is unresolved.', at + 18, 8);
      return;
    }
    const streamed = Boolean(entry.flags & 8);
    if (!index && streamed) return; // Only the directory locates the end of a streamed payload.
    const stop = local.stop + entry.packed;
    const payloadEnd = Math.min(stop, limit);
    if (payloadEnd > local.stop) member.payload = region(local.stop, payloadEnd, entry.name, 'payload', 3,
      `${entry.packed} B compressed · ${entry.expanded} B declared output`);
    if (stop > limit) {
      warn('entry-length', 'Declared payload crosses the next record boundary.', entry.record.start + (index ? 20 : 18), 4);
      return;
    }
    if (!streamed) return stop;
    const signed = signature(view, stop, DESCRIPTOR);
    // An unsigned descriptor can have the optional signature as its CRC.
    const bare = stop + 12 <= limit && u32(stop) === entry.crc &&
      u32(stop + 4) === entry.packed && u32(stop + 8) === entry.expanded;
    const pos = stop + (signed && !bare ? 4 : 0);
    if (pos + 12 > limit) {
      warn('missing-descriptor', 'Incomplete data descriptor after streamed member.', stop < limit ? stop : at + 6);
      return;
    }
    member.descriptor = region(stop, pos + 12, 'Data descriptor · ' + entry.name, 'metadata', 6,
      'Final CRC and byte counts for the streamed payload.', [
        field('CRC-32', hexOffset(u32(pos), 8), pos, 4),
        field('Compressed size', u32(pos + 4), pos + 4, 4),
        field('Uncompressed size', u32(pos + 8), pos + 8, 4),
      ]);
    if (u32(pos) !== entry.crc || u32(pos + 4) !== entry.packed || u32(pos + 8) !== entry.expanded)
      warn('descriptor-mismatch', 'Stream descriptor disagrees with its directory entry.', pos, 12);
    return pos + 12;
  }

  function readDirectory(end: number) {
    const { start, base } = layout(view, end);
    const count = u16(end + 10);
    const size = u32(end + 12);
    const offset = u32(end + 16);
    const commentLength = u16(end + 20);
    const stop = Math.min(bytes.length, end + 22 + commentLength);
    const fields = [
      field('Signature', 'PK 05 06', end, 4),
      field('Disk number', u16(end + 4), end + 4, 2),
      field('Directory disk', u16(end + 6), end + 6, 2),
      field('Entries on disk', u16(end + 8), end + 8, 2),
      field('Entries', count, end + 10, 2),
      field('Directory size', size, end + 12, 4),
      field('Directory offset', offset, end + 16, 4),
      field('Comment length', commentLength, end + 20, 2),
    ];
    if (stop > end + 22) fields.push(field('Archive comment', readText(end + 22, stop - end - 22, false), end + 22, stop - end - 22));
    region(end, stop, 'End of central directory', 'trailer', 5, `${count} entries · ${size} directory bytes`, fields);
    if (stop < end + 22 + commentLength) warn('truncated-comment', 'Archive comment is incomplete.', end + 20, 2);
    if (stop < bytes.length) {
      region(stop, bytes.length, 'Suffix', 'padding', 8, 'Appended bytes beyond the archive comment.');
      warn('suffix', 'Possible polyglot suffix after the declared ZIP end.', stop, bytes.length - stop);
    }
    if (signature(view, end - 20, 0x07064b50) || [size, offset].includes(0xffffffff)) {
      warn('zip64', 'ZIP64 directory addressing is unsupported.', end + 12, 8);
      return;
    }
    if (u16(end + 4) || u16(end + 6) || count !== u16(end + 8)) {
      warn('multipart', 'Directory disk or entry counts indicate a split or inconsistent archive.', end + 4, 8);
      return;
    }
    if (base < 0 || (count && !signature(view, start, CENTRAL))) {
      warn('directory-layout', 'Directory size and offset do not locate a central header.', end + 12, 8);
      return;
    }
    const links = new Map<number, { index: Header; member: ZipMember }>();
    let pos = start;
    while (members.length < Math.min(count, MAX_MEMBERS) && pos < end && signature(view, pos, CENTRAL)) {
      const index = header(pos, end, true);
      if (!index) break;
      const { name, method, packed, expanded } = index;
      const member = { name, method, packed, expanded, sizesKnown: !index.zip64, directory: index.record };
      members.push(member);
      if (!index.zip64 && expanded > 1000 * packed)
        warn('compression-ratio', `${name} declares ${expanded} B from ${packed} B. Possible ZIP bomb.`, pos + 20, 8);
      const local = base + u32(pos + 42);
      if (u16(pos + 34)) warn('multipart', 'Member starts on another disk.', pos + 34, 2);
      else if (u32(pos + 42) === 0xffffffff) warn('zip64', 'Member uses a ZIP64 local offset.', pos + 42, 4);
      else if (links.has(local) || local + 30 > start || !signature(view, local, LOCAL))
        warn('local-offset', 'Local header pointer is duplicated or invalid.', pos + 42, 4);
      else links.set(local, { index, member });
      pos = index.stop;
    }
    if (members.length === MAX_MEMBERS && count > MAX_MEMBERS)
      warn('entry-limit', `Inspection limited to ${MAX_MEMBERS} directory entries.`, end + 10, 2);
    else if (members.length !== count || pos !== end)
      warn('directory-length', 'Directory records disagree with the EOCD count or size.', end + 10, 6);

    const offsets = Array.from(links.keys()).sort((a, b) => a - b);
    offsets.forEach((at, i) => {
      const { index, member } = links.get(at)!;
      readLocal(at, offsets[i + 1] ?? start, index, member);
    });
    const first = offsets[0] ?? start;
    if (first > 0 && links.size === count && pos === end) {
      region(0, first, 'Prefix', 'padding', 8, 'Bytes before the first indexed ZIP record.');
      warn('prefix', 'Leading bytes may be a wrapper or polyglot prefix.', 0, first);
    }
  }

  const end = findFooter(view, false);
  if (end >= 0) readDirectory(end);
  else {
    warn('missing-eocd', 'End of central directory is missing or incomplete.', bytes.length - 1);
    let pos = 0;
    while (signature(view, pos, LOCAL) && members.length < MAX_MEMBERS) {
      const next = readLocal(pos, bytes.length);
      if (next === undefined) break;
      pos = next;
    }
  }
  parsed.regions.sort((a, b) => a.start - b.start);
  parsed.bloat = parsed.regions.map(r => ({
    regionId: r.id, label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex,
  }));
  const label = end < 0 ? 'recovered local record' : 'indexed member';
  parsed.summary = `${members.length} ${label}${members.length === 1 ? '' : 's'} · ${bytes.length} B`;
  return parsed;
}
