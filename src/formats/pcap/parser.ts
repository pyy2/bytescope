import type {
  BloatSlice, ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile,
} from '../../core/types';

export interface Packet {
  number: number;
  timeUs: number;
  captured: number;
  original: number;
  protocol: string;
  layers: ByteRegion[];
}

export interface Capture {
  order?: string;
  packets: Packet[];
}

function byteOrder(bytes: Uint8Array) {
  if (bytes.length < 4) return undefined;
  const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  if (magic === 0xd4c3b2a1) return true;
  if (magic === 0xa1b2c3d4) return false;
  return undefined;
}

export function detectPcap(bytes: Uint8Array, _fileName?: string) {
  return byteOrder(bytes) !== undefined;
}

function field(key: string, value: string | number, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

// Readers use exclusive limits. Convert to ByteScope's inclusive ranges here.
function region(name: string, start: number, limit: number, colorIndex: ColorIndex,
  category: ByteRegion['category'], summary: string, fields?: DecodedField[]): ByteRegion {
  return { id: `pcap-${start}`, name, start, end: limit - 1, colorIndex, category, summary, fields };
}

function dissect(view: DataView, packet: Packet, start: number, limit: number, linkType: number,
  diagnostics: FormatDiagnostic[]) {
  const { layers } = packet;
  let pos = start;
  let bound = limit;
  const u16 = (at: number) => view.getUint16(at);
  const u8 = (at: number) => view.getUint8(at);

  function problem(code: string, message: string, at: number, length: number) {
    diagnostics.push({ code, message, severity: 'warning', start: at, end: at + length - 1 });
  }

  function need(size: number, name: string) {
    if (pos + size <= bound) return true;
    const anchor = pos < bound ? pos : layers[layers.length - 1].end;
    problem('SHORT_LAYER', `${name} needs ${size} bytes, ${bound - pos} available.`, anchor, Math.max(1, bound - pos));
    return false;
  }

  function consume(name: string, size: number, color: ColorIndex, category: ByteRegion['category'],
    summary: string, fields?: DecodedField[]) {
    if (size > 0) layers.push(region(name, pos, pos + size, color, category, summary, fields));
    pos += size;
  }

  function headers() {
    if (linkType !== 1 || !need(14, 'Ethernet')) return;
    const mac = (at: number) => Array.from({ length: 6 }, (_, i) =>
      u8(at + i).toString(16).padStart(2, '0')).join(':');
    const type = u16(pos + 12);
    packet.protocol = 'Ethernet';
    consume('Ethernet', 14, 3, 'header', `${mac(pos + 6)} → ${mac(pos)}`, [
      field('Destination MAC', mac(pos), pos, 6),
      field('Source MAC', mac(pos + 6), pos + 6, 6),
      field('EtherType', '0x' + type.toString(16).padStart(4, '0'), pos + 12, 2),
    ]);
    if (type !== 0x0800 || !need(20, 'IPv4')) return;

    const version = u8(pos) >> 4;
    const ihl = (u8(pos) & 15) * 4;
    const total = u16(pos + 2);
    if (version !== 4 || ihl < 20 || total < ihl) {
      problem('INVALID_IPV4', 'Inconsistent IPv4 version or header/datagram length.', pos, 4);
      return;
    }
    if (!need(ihl, 'IPv4 header')) return;
    if (pos + total > limit && packet.captured >= packet.original) {
      problem('SHORT_IPV4', 'Datagram length exceeds the available frame.', pos + 2, 2);
    }
    bound = Math.min(limit, pos + total);
    const protocol = u8(pos + 9);
    const fragment = u16(pos + 6);
    const ip = (at: number) => [0, 1, 2, 3].map(i => u8(at + i)).join('.');
    packet.protocol = 'IPv4';
    consume('IPv4', ihl, 4, 'header', `${ip(pos + 12)} → ${ip(pos + 16)}`, [
      field('Version', version, pos, 1),
      field('Header length', ihl, pos, 1),
      field('Total length', total, pos + 2, 2),
      field('Fragment offset (bytes)', (fragment & 0x1fff) * 8, pos + 6, 2),
      field('TTL', u8(pos + 8), pos + 8, 1),
      field('Protocol', protocol, pos + 9, 1),
      field('Source IP', ip(pos + 12), pos + 12, 4),
      field('Destination IP', ip(pos + 16), pos + 16, 4),
    ]);
    if ((fragment & 0x1fff) !== 0 || (protocol !== 6 && protocol !== 17)) return;

    const tcp = protocol === 6;
    const name = tcp ? 'TCP' : 'UDP';
    if (!need(tcp ? 20 : 8, name)) return;
    const ports = [
      field('Source port', u16(pos), pos, 2),
      field('Destination port', u16(pos + 2), pos + 2, 2),
    ];
    const route = `${u16(pos)} → ${u16(pos + 2)}`;
    if (tcp) {
      const size = (u8(pos + 12) >> 4) * 4;
      if (size < 20) {
        problem('INVALID_TCP', 'TCP data offset is smaller than the base header.', pos + 12, 1);
        return;
      }
      if (!need(size, 'TCP header')) return;
      consume(name, size, 5, 'header', route, [
        ...ports, field('Sequence', view.getUint32(pos + 4), pos + 4, 4),
        field('Acknowledgment', view.getUint32(pos + 8), pos + 8, 4),
        field('Header length', size, pos + 12, 1),
        field('Flags', '0x' + u8(pos + 13).toString(16).padStart(2, '0'), pos + 13, 1),
        field('Window', u16(pos + 14), pos + 14, 2),
      ]);
    } else {
      const length = u16(pos + 4);
      if (length < 8 || (length > total - ihl && !(fragment & 0x2000))) {
        problem('INVALID_UDP', 'UDP length is inconsistent with the IPv4 datagram.', pos + 4, 2);
        return;
      }
      const udpEnd = Math.min(bound, pos + length);
      consume(name, 8, 6, 'header', route, [
        ...ports, field('Length', length, pos + 4, 2),
        field('Checksum', u16(pos + 6), pos + 6, 2),
      ]);
      consume('Payload', udpEnd - pos, 7, 'payload', 'Captured UDP data.');
    }
    packet.protocol = name;
  }

  headers();
  consume('Payload', bound - pos, 7, 'payload', 'Captured packet data.');
  consume('Frame suffix', limit - pos, 8, 'trailer', 'Bytes following the IPv4 datagram.');
}

export function parsePcap(bytes: Uint8Array): ParsedFile {
  const data: Capture = { packets: [] };
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const result: ParsedFile = {
    formatId: 'pcap', formatName: 'PCAP Capture', summary: 'Incomplete capture header.',
    regions, diagnostics, bloat, data,
  };
  const le = byteOrder(bytes);
  const size = bytes.length;
  function issue(code: string, message: string, start: number, end: number,
    severity: FormatDiagnostic['severity'] = 'error') {
    diagnostics.push({ code, message, severity, ...(size ? { start, end } : {}) });
  }
  if (size < 24 || le === undefined) {
    const invalid = size >= 4 && le === undefined;
    result.summary = invalid ? 'Unrecognized capture signature.' : 'Incomplete 24-byte capture header.';
    if (size) regions.push(region('Global header', 0, Math.min(size, 24), 1, 'header', result.summary));
    issue(invalid ? 'BAD_MAGIC' : 'SHORT_GLOBAL_HEADER', result.summary, 0, invalid ? 3 : size - 1);
    return result;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  const u32 = (at: number) => view.getUint32(at, le);
  const order = le ? 'Little-endian' : 'Big-endian';
  data.order = order;
  const version = `${view.getUint16(4, le)}.${view.getUint16(6, le)}`;
  const snaplen = u32(16);
  const linkType = u32(20) & 0xffff;
  regions.push(region('Global header', 0, 24, 1, 'header', `${order} · PCAP ${version}`, [
    field('Magic', le ? 'D4 C3 B2 A1' : 'A1 B2 C3 D4', 0, 4),
    field('Byte order', order, 0, 4), field('Version', version, 4, 4),
    field('Reserved 1', u32(8), 8, 4), field('Reserved 2', u32(12), 12, 4),
    field('Snapshot length', snaplen, 16, 4), field('Link type', linkType, le ? 20 : 22, 2),
  ]));
  if (version !== '2.4') issue('VERSION', `Unexpected PCAP version ${version}.`, 4, 7, 'warning');
  if (!snaplen) issue('ZERO_SNAPLEN', 'Snapshot length is zero.', 16, 19, 'warning');

  let pos = 24;
  while (pos < size) {
    if (size - pos < 16 || data.packets.length === 10000) {
      const short = size - pos < 16;
      const message = short ? 'Incomplete 16-byte record header.' : 'Display limit of 10,000 records reached.';
      regions.push(region(short ? 'Partial record' : 'Remaining records', pos, size, 2, 'metadata', message));
      issue(short ? 'SHORT_RECORD_HEADER' : 'RECORD_LIMIT', message, pos, size - 1, short ? 'error' : 'info');
      break;
    }
    const seconds = u32(pos);
    const micros = u32(pos + 4);
    const captured = u32(pos + 8);
    const original = u32(pos + 12);
    const start = pos + 16;
    const limit = Math.min(size, start + captured);
    const number = data.packets.length + 1;
    const record = region(`Record #${number}`, pos, start, 2, 'metadata',
      `${seconds}.${String(micros).padStart(6, '0')} s`, [
        field('Seconds', seconds, pos, 4), field('Microseconds', micros, pos + 4, 4),
        field('Captured length', captured, pos + 8, 4), field('Original length', original, pos + 12, 4),
      ]);
    if (micros >= 1e6) issue('BAD_TIMESTAMP', 'Fraction exceeds one second.', pos + 4, pos + 7, 'warning');
    if (captured > original || captured > snaplen) {
      issue('CAPTURE_LENGTH', 'Captured length exceeds wire length or snapshot limit.', pos + 8, pos + 11, 'warning');
    }
    if (captured > size - start) issue('SHORT_RECORD_DATA', 'Frame ends before its declared captured length.', pos + 8, pos + 11);
    const packet: Packet = {
      number, captured, original, timeUs: seconds * 1e6 + micros,
      protocol: linkType === 1 ? 'Ethernet' : `Link ${linkType}`, layers: [record],
    };
    if (start < limit) dissect(view, packet, start, limit, linkType, diagnostics);
    data.packets.push(packet);
    regions.push(...packet.layers);
    pos = limit;
  }
  const totals = new Map<ColorIndex, BloatSlice>();
  for (const r of regions) {
    const item = totals.get(r.colorIndex) ?? { label: r.colorIndex === 2 ? 'Record metadata' : r.name,
      colorIndex: r.colorIndex, bytes: 0, regionId: r.id };
    item.bytes += r.end - r.start + 1;
    totals.set(r.colorIndex, item);
  }
  bloat.push(...totals.values());
  result.summary = `${order} PCAP ${version} · ${data.packets.length} records inspected · snaplen ${snaplen} B`;
  return result;
}
