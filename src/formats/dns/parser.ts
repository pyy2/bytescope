import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

const sections = ['Question', 'Answer', 'Authority', 'Additional'] as const;
const countKeys = ['QDCOUNT', 'ANCOUNT', 'NSCOUNT', 'ARCOUNT'];
const typeNames: Record<number, string> = {
  1: 'A', 2: 'NS', 3: 'MD', 4: 'MF', 5: 'CNAME', 6: 'SOA', 7: 'MB', 8: 'MG',
  9: 'MR', 10: 'NULL', 11: 'WKS', 12: 'PTR', 13: 'HINFO', 14: 'MINFO',
  15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 41: 'OPT', 255: 'ANY',
};

export const flagLayout = [
  { key: 'QR', shift: 15, width: 1 }, { key: 'Opcode', shift: 11, width: 4 },
  { key: 'AA', shift: 10, width: 1 }, { key: 'TC', shift: 9, width: 1 },
  { key: 'RD', shift: 8, width: 1 }, { key: 'RA', shift: 7, width: 1 },
  { key: 'Z', shift: 6, width: 1 }, { key: 'AD', shift: 5, width: 1 },
  { key: 'CD', shift: 4, width: 1 }, { key: 'RCODE', shift: 0, width: 4 },
];

export interface DnsPointer {
  offset: number;
  target: number;
  suffix: string;
}

export interface DnsData {
  pointers: DnsPointer[];
}

function field(key: string, value: string | number, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

class WireError extends Error {
  constructor(readonly code: string, message: string, readonly offset: number) {
    super(message);
  }
}

interface Suffix {
  text: string;
  size: number;
}

function labelText(bytes: Uint8Array, start: number, end: number) {
  let text = '';
  for (let i = start; i < end; i++) {
    const b = bytes[i];
    text += b > 32 && b < 127 && b !== 46 && b !== 92
      ? String.fromCharCode(b)
      : '\\' + String(b).padStart(3, '0');
  }
  return text;
}

export function parseDns(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const pointers: DnsPointer[] = [];
  const suffixes = new Map<number, Suffix>();
  let pos = 0;
  const limit = Math.min(bytes.length, 65535);
  const result: ParsedFile = {
    formatId: 'dns', formatName: 'DNS Wire Packet', regions, diagnostics,
    bloat: [], summary: 'Incomplete DNS header', data: { pointers } satisfies DnsData,
  };

  function report(code: string, message: string, start: number, end = start, warning = false) {
    const bounds = bytes.length ? {
      start: Math.min(start, bytes.length - 1), end: Math.min(end, bytes.length - 1),
    } : {};
    diagnostics.push({ code, message, severity: warning ? 'warning' : 'error', ...bounds });
  }

  function requireBytes(count: number, end: number, what: string) {
    if (pos + count > end) {
      throw new WireError('TRUNCATED_FIELD', `Incomplete ${what}.`, pos);
    }
  }

  // Only previously decoded label boundaries can be targets. Caching their expanded
  // suffixes also resolves pointer chains without repeatedly walking the packet.
  function readName(end: number, key: string, fields: DecodedField[]): string {
    const start = pos;
    const labels: { offset: number; text: string; size: number }[] = [];
    const parts: DecodedField[] = [];
    let size = 1;
    let suffix: Suffix = { text: '.', size: 1 };
    while (true) {
      requireBytes(1, end, key);
      const offset = pos;
      const octet = bytes[pos++];
      if (octet === 0) {
        suffixes.set(offset, suffix);
        parts.push(field('Root', '.', offset, 1));
        break;
      }
      if ((octet & 0xc0) === 0xc0) {
        requireBytes(1, end, 'compression pointer');
        const target = ((octet & 63) << 8) | bytes[pos++];
        const prior = suffixes.get(target);
        if (!prior || target >= start) {
          throw new WireError('INVALID_POINTER', `Pointer to byte ${target} does not reference a prior name boundary.`, offset);
        }
        suffix = prior;
        pointers.push({ offset, target, suffix: prior.text });
        parts.push(field('Pointer', `→ ${target} (${prior.text})`, offset, 2));
        suffixes.set(offset, prior);
        break;
      }
      if (octet > 63) throw new WireError('INVALID_LABEL', 'Reserved label encoding.', offset);
      requireBytes(octet, end, 'domain label');
      size += octet + 1;
      if (size > 255) throw new WireError('NAME_TOO_LONG', 'Domain name exceeds 255 octets.', offset);
      const text = labelText(bytes, pos, pos + octet);
      labels.push({ offset, text, size: octet + 1 });
      parts.push(field('Label', text, offset, octet + 1));
      pos += octet;
    }
    if (size - 1 + suffix.size > 255) {
      throw new WireError('NAME_TOO_LONG', 'Expanded name exceeds 255 octets.', start);
    }
    for (let i = labels.length - 1; i >= 0; i--) {
      const label = labels[i];
      suffix = {
        text: label.text + (suffix.text === '.' ? '.' : '.' + suffix.text),
        size: suffix.size + label.size,
      };
      if (label.offset < 16384) suffixes.set(label.offset, suffix);
    }
    fields.push(field(key, suffix.text, start, pos - start), ...parts);
    return suffix.text;
  }

  function readData(type: number, rrClass: number, end: number, fields: DecodedField[]): string {
    const start = pos;
    const length = end - start;
    if ((type === 1 || type === 28) && rrClass === 1) {
      const expected = type === 1 ? 4 : 16;
      if (length !== expected) {
        report('ADDRESS_LENGTH', `${typeNames[type]} needs ${expected} octets, found ${length}.`, start - 2, start - 1, true);
      } else if (type === 1) {
        return bytes.subarray(start, end).join('.');
      } else {
        const groups = [];
        for (let i = start; i < end; i += 2) groups.push(view.getUint16(i).toString(16));
        return groups.join(':');
      }
    }
    if ([2, 3, 4, 5, 6, 7, 8, 9, 12, 14, 15, 33].includes(type)) {
      if (type === 15 || type === 33) {
        const keys = type === 15 ? ['Preference'] : ['Priority', 'Weight', 'Port'];
        for (const key of keys) {
          requireBytes(2, end, key);
          fields.push(field(key, view.getUint16(pos), pos, 2));
          pos += 2;
        }
      }
      const names = [readName(end, 'Target', fields)];
      if (type === 6 || type === 14) names.push(readName(end, 'Mailbox', fields));
      if (type === 6) {
        for (const key of ['Serial', 'Refresh', 'Retry', 'Expire', 'Minimum']) {
          requireBytes(4, end, key);
          fields.push(field(key, view.getUint32(pos), pos, 4));
          pos += 4;
        }
      }
      if (pos !== end) report('RDATA_REMAINDER', 'Extra bytes after record data.', pos, end - 1, true);
      return names.join(' ');
    }
    return `${length} octets`;
  }

  let recordStart = 0;
  try {
    requireBytes(12, limit, '12-byte DNS header');
    const id = '0x' + view.getUint16(0).toString(16).padStart(4, '0');
    const flags = view.getUint16(2);
    const counts = sections.map((_, i) => view.getUint16(4 + 2 * i));
    const fields = [field('Transaction ID', id, 0, 2)];
    if (bytes.length > limit) {
      report('MESSAGE_TOO_LONG', 'DNS message exceeds 65535 octets.', limit, bytes.length - 1);
    }
    for (const { key, shift, width } of flagLayout) {
      fields.push(field(key, (flags >>> shift) & ((1 << width) - 1), shift >= 8 ? 2 : 3, 1));
    }
    counts.forEach((count, i) => fields.push(field(countKeys[i], count, 4 + i * 2, 2)));
    result.summary = `${flags & 0x8000 ? 'Response' : 'Query'} ${id} · ${counts[0]} questions · ${counts[1]} answers`;
    regions.push({
      id: 'header', name: 'DNS header', start: 0, end: 11, category: 'header',
      colorIndex: 1, summary: result.summary, fields,
    });
    if (flags & 0x40) report('RESERVED_FLAG', 'Reserved Z flag is set.', 3, 3, true);
    pos = 12;
    for (const [s, section] of sections.entries()) {
      for (let i = 0; i < counts[s]; i++) {
        recordStart = pos;
        const fields: DecodedField[] = [];
        const name = readName(limit, s === 0 ? 'QNAME' : 'Owner', fields);
        requireBytes(s === 0 ? 4 : 10, limit, `${section} fields`);
        const type = view.getUint16(pos);
        const rrClass = view.getUint16(pos + 2);
        const typeName = typeNames[type] ?? `TYPE${type}`;
        if (type === 0) report('RESERVED_TYPE', 'Type zero is reserved.', pos, pos + 1);
        if (rrClass === 0 && type !== 41) {
          report('RESERVED_CLASS', 'Class zero is reserved.', pos + 2, pos + 3);
        }
        fields.push(field('Type', typeName, pos, 2), field('Class', rrClass === 1 ? 'IN' : rrClass, pos + 2, 2));
        pos += 4;
        let summary = `${name} ${typeName}`;
        if (s !== 0) {
          const length = view.getUint16(pos + 4);
          fields.push(field('TTL', view.getUint32(pos), pos, 4), field('RDLENGTH', length, pos + 4, 2));
          pos += 6;
          const start = pos;
          const end = pos + length;
          requireBytes(length, limit, 'RDATA');
          try {
            const value = readData(type, rrClass, end, fields);
            if (length) fields.push(field('RDATA', value, start, length));
            summary += ' → ' + value;
          } catch (error) {
            if (!(error instanceof WireError)) throw error;
            report(error.code, error.message, Math.min(error.offset, end - 1));
          }
          pos = end;
        }
        regions.push({
          id: `${section}-${i}`, name: `${section} ${i + 1}`, start: recordStart, end: pos - 1,
          colorIndex: ([2, 4, 5, 6] as const)[s], category: s === 0 ? 'index' : 'payload', summary, fields,
        });
      }
    }
    if (pos < bytes.length) {
      report('TRAILING_BYTES', 'Bytes follow the declared DNS sections.', pos, bytes.length - 1, true);
      regions.push({
        id: 'trailer', name: 'Trailing bytes', start: pos, end: bytes.length - 1,
        colorIndex: 8, category: 'trailer', summary: 'Outside the declared sections',
      });
    }
  } catch (error) {
    if (!(error instanceof WireError)) throw error;
    report(error.code, error.message, error.offset);
    if (recordStart < bytes.length) {
      regions.push({
        id: 'incomplete', name: 'Undecoded bytes', start: recordStart, end: bytes.length - 1,
        colorIndex: 8, category: 'payload', summary: error.message,
      });
    }
  }
  result.bloat = regions.map(r => ({
    label: r.name, bytes: r.end - r.start + 1, regionId: r.id, colorIndex: r.colorIndex,
  }));
  return result;
}

const otherSignatures = [
  [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10], [0, 0x61, 0x73, 0x6d],
  [0x7f, 0x45, 0x4c, 0x46], [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8],
  Array.from('SQLite format 3\0', c => c.charCodeAt(0)), Array.from('%PDF-', c => c.charCodeAt(0)),
];

export function detectDns(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.length < 12 || bytes.length > 65535) return false;
  const named = /\.dns$/i.test(fileName ?? '');
  if (!named && otherSignatures.some(sig => sig.every((b, i) => bytes[i] === b))) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const opcode = (bytes[2] >>> 3) & 15;
  if (![0, 1, 2, 4, 5, 6].includes(opcode) || (bytes[3] & 0x40)) return false;
  const questions = view.getUint16(4);
  const records = view.getUint16(6) + view.getUint16(8) + view.getUint16(10);
  if (questions + records === 0) return named && bytes.length === 12 && Boolean(bytes[2] & 0x80);
  if (12 + questions * 5 + records * 11 > bytes.length) return false;
  const parsed = parseDns(bytes);
  return parsed.diagnostics.every(d => named && d.code === 'ADDRESS_LENGTH');
}
