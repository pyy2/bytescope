import type { ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hex2 } from '../../core/rangeIndex';

const names: Record<number, string> = {
  1: 'BOOLEAN', 2: 'INTEGER', 3: 'BIT STRING', 4: 'OCTET STRING',
  5: 'NULL', 6: 'OBJECT IDENTIFIER', 10: 'ENUMERATED', 12: 'UTF8String',
  16: 'SEQUENCE', 17: 'SET', 18: 'NumericString', 19: 'PrintableString',
  20: 'TeletexString', 22: 'IA5String', 23: 'UTCTime', 24: 'GeneralizedTime',
  30: 'BMPString',
};

const oidNames: Record<string, string> = {
  '1.2.840.113549.1.1.1': 'rsaEncryption',
  '1.2.840.113549.1.1.11': 'sha256WithRSAEncryption',
  '1.2.840.10045.2.1': 'id-ecPublicKey',
  '1.2.840.10045.3.1.7': 'prime256v1 (P-256)',
  '1.2.840.10045.4.3.2': 'ecdsa-with-SHA256',
  '2.16.840.1.101.3.4.2.1': 'SHA-256',
  '2.5.4.3': 'commonName (CN)',
  '2.5.4.10': 'organizationName',
  '2.5.29.19': 'basicConstraints',
  '2.5.29.17': 'subjectAltName',
};

interface Header {
  tag: number;
  lengthStart: number;
  valueStart: number;
  length: number;
}

type Problem = { code: string; message: string; at: number };

function readHeader(bytes: Uint8Array, start: number, limit: number): Header | Problem {
  let pos = start + 1;
  let tag = bytes[start] & 31;
  if (tag === 31) {
    tag = 0;
    if (pos < limit && bytes[pos] === 0x80) {
      return { code: 'INVALID_TAG', message: 'Leading zero group in high tag number.', at: pos };
    }
    while (true) {
      if (pos >= limit) {
        return { code: 'TRUNCATED_TAG', message: 'Tag number is incomplete.', at: pos - 1 };
      }
      const octet = bytes[pos++];
      tag = tag * 128 + (octet & 127);
      if (!Number.isSafeInteger(tag) || (octet < 128 && tag < 31)) {
        return { code: 'INVALID_TAG', message: 'Unsupported or non-minimal tag number.', at: pos - 1 };
      }
      if (octet < 128) break;
    }
  }

  const lengthStart = pos;
  if (pos >= limit) {
    return { code: 'TRUNCATED_LENGTH', message: 'Length octet is missing.', at: pos - 1 };
  }
  let length = bytes[pos++];
  if (length >= 128) {
    const count = length & 127;
    if (count === 0) {
      return { code: 'INDEFINITE_LENGTH', message: 'DER requires a definite length.', at: lengthStart };
    }
    if (pos + count > limit) {
      return { code: 'TRUNCATED_LENGTH', message: 'Long-form length is incomplete.', at: lengthStart };
    }
    if (bytes[pos] === 0 || (count === 1 && bytes[pos] < 128)) {
      return { code: 'NON_MINIMAL_LENGTH', message: 'Length uses redundant octets.', at: lengthStart };
    }
    if (count > 6) {
      return { code: 'LENGTH_OVERFLOW', message: 'Value length exceeds supported file size.', at: lengthStart };
    }
    length = 0;
    for (let i = 0; i < count; i++) length = length * 256 + bytes[pos++];
  }
  return { tag, lengthStart, valueStart: pos, length };
}

export function detectDer(bytes: Uint8Array, fileName = ''): boolean {
  const named = /\.(der|crt|cer)$/i.test(fileName);
  if (!bytes.length || (!named && (bytes[0] !== 0x30 || bytes[1] !== 0x82))) return false;
  const tag = bytes[0] & 31;
  if (bytes[0] >>> 6 || !names[tag]) return false;
  const root = readHeader(bytes, 0, bytes.length);
  if ('code' in root) return false;
  const stop = root.valueStart + root.length;
  if (stop > bytes.length || (!named && stop !== bytes.length)) return false;
  // A matching extension also permits an overlay after a recognizable object.
  const parsed = parseDer(bytes.subarray(0, stop));
  return parsed.diagnostics.every(d => d.code === 'TREE_LIMIT' || d.code === 'OID_LIMIT');
}

type Report = (code: string, message: string, start: number, end?: number) => void;

function decodeOid(bytes: Uint8Array, start: number, end: number, report: Report): string {
  const arcs: bigint[] = [];
  let arc = 0n;
  let first = true;
  if (start === end) {
    report('INVALID_OID', 'OID has no subidentifiers.', start - 1);
    return 'Empty OID';
  }
  for (let i = start; i < end; i++) {
    if (i - start >= 256) {
      report('OID_LIMIT', 'OID exceeds the decoding limit of 256 octets.', i, end - 1);
      return 'Long OID';
    }
    const b = bytes[i];
    if (first && b === 128) {
      report('INVALID_OID', 'OID subidentifier has a redundant leading group.', i);
      return 'Invalid OID';
    }
    arc = arc * 128n + BigInt(b & 127);
    first = b < 128;
    if (!first) continue;
    if (!arcs.length) {
      const prefix = arc < 40n ? 0n : arc < 80n ? 1n : 2n;
      arcs.push(prefix);
      arc -= prefix * 40n;
    }
    arcs.push(arc);
    arc = 0n;
  }
  if (!first) {
    report('INVALID_OID', 'OID ends inside a subidentifier.', end - 1);
    return 'Incomplete OID';
  }
  const oid = arcs.join('.');
  return oidNames[oid] ? oid + ' · ' + oidNames[oid] : oid;
}

function checkUniversal(bytes: Uint8Array, tag: number, start: number, end: number,
  valueStart: number, report: Report) {
  const size = end - valueStart;
  const first = bytes[valueStart];
  const constructed = Boolean(bytes[start] & 32);
  if (tag === 0 || tag === 15) {
    report('RESERVED_TAG', 'Reserved universal tag in a DER object.', start);
  } else if (names[tag] && constructed !== (tag === 16 || tag === 17)) {
    report('INVALID_FORM', 'Tag has the wrong primitive or constructed form.', start);
  } else if (tag === 1 && (size !== 1 || (first !== 0 && first !== 255))) {
    report('INVALID_BOOLEAN', 'DER BOOLEAN requires a single 00 or FF octet.', start, end - 1);
  } else if (tag === 5 && size !== 0) {
    report('INVALID_NULL', 'NULL must have an empty value.', valueStart, end - 1);
  } else if (tag === 2 || tag === 10) {
    const nextNegative = (bytes[valueStart + 1] & 128) !== 0;
    if (!size || (size > 1 && ((first === 0 && !nextNegative) || (first === 255 && nextNegative)))) {
      report('INVALID_INTEGER', 'Integer requires a minimal signed encoding.', start, end - 1);
    }
  } else if (tag === 3 && (!size || first > 7 || (size === 1 && first !== 0) ||
      (bytes[end - 1] & ((1 << first) - 1)) !== 0)) {
    report('INVALID_BIT_STRING', 'Invalid unused-bit count or nonzero padding bits.', start, end - 1);
  }
}

function decodeValue(bytes: Uint8Array, tag: number, start: number, end: number, report: Report): string {
  const size = end - start;
  const prefix = bytes.subarray(start, Math.min(end, start + 80));
  if (tag === 6) return decodeOid(bytes, start, end, report);
  if (tag === 2 && size > 0 && size <= 16) {
    let value = bytes[start] & 128 ? -1n : 0n;
    for (const octet of prefix) value = value * 256n + BigInt(octet);
    return value.toString();
  }
  if ([12, 18, 19, 22, 23, 24, 30].includes(tag)) {
    const decoder = new TextDecoder(tag === 30 ? 'utf-16be' : 'utf-8');
    return decoder.decode(prefix) + (prefix.length < size ? '…' : '');
  }
  if (tag === 5 && !size) return 'NULL';
  if (tag === 1 && size === 1) return bytes[start] ? 'TRUE' : 'FALSE';
  return Array.from(prefix.subarray(0, 16), hex2).join(' ') + (size > 16 ? ' …' : '');
}

// Attach certificate roles only after matching the envelope and required TBS fields.
function annotateCertificate(bytes: Uint8Array, root: ByteRegion): boolean {
  const envelope = root.children ?? [];
  const [tbs, algorithm, signature] = envelope;
  if (bytes[root.start] !== 0x30 || envelope.length !== 3 ||
      bytes[tbs.start] !== 0x30 || bytes[algorithm.start] !== 0x30 || bytes[signature.start] !== 3) return false;
  const fields = tbs.children ?? [];
  const base = fields.length && bytes[fields[0].start] === 0xa0 ? 1 : 0;
  const tags = [2, 48, 48, 48, 48, 48];
  if (!tags.every((tag, i) => fields[i + base] && bytes[fields[i + base].start] === tag)) return false;

  root.name = 'Certificate';
  tbs.name = 'TBSCertificate';
  algorithm.name = 'Signature algorithm';
  signature.name = 'Signature value';
  if (base) fields[0].name = 'Version';
  const roles = ['Serial number', 'TBS signature algorithm', 'Issuer', 'Validity', 'Subject', 'Subject public key info'];
  roles.forEach((role, i) => { fields[i + base].name = role; });
  const dates = fields[base + 3].children ?? [];
  if (dates.length === 2) {
    dates[0].name = 'Not before';
    dates[1].name = 'Not after';
  }
  for (const field of fields.slice(base + 6)) {
    if (bytes[field.start] === 0xa3) field.name = 'Extensions';
  }
  return true;
}

export function parseDer(bytes: Uint8Array): ParsedFile {
  const diagnostics: FormatDiagnostic[] = [];
  const regions: ByteRegion[] = [];
  const report: Report = (code, message, start, end = start) => {
    diagnostics.push({ severity: 'error', code, message, start, end });
  };
  let count = 0;
  function parseNode(start: number, limit: number, depth: number): ByteRegion {
    count++;
    const id = 'tlv-' + start;
    const header = readHeader(bytes, start, limit);
    if ('code' in header) {
      report(header.code, header.message, header.at);
      return { id, start, end: limit - 1, name: 'Malformed TLV', category: 'payload', colorIndex: 8, summary: header.message };
    }
    const { tag, valueStart, lengthStart, length } = header;
    const cls = bytes[start] >>> 6;
    const constructed = Boolean(bytes[start] & 32);
    const stop = Math.min(limit, valueStart + length);
    if (stop - valueStart !== length) {
      report('TRUNCATED_VALUE', 'Declared value extends past its enclosing boundary.', lengthStart, valueStart - 1);
    }
    if (cls === 0 && stop - valueStart === length) {
      checkUniversal(bytes, tag, start, stop, valueStart, report);
    }
    const className = ['Universal', 'Application', 'Context', 'Private'][cls];
    const name = cls === 0 && names[tag] ? names[tag] : className + ' [' + tag + ']';
    const summary = constructed ? length + ' value bytes' : decodeValue(bytes, cls ? -1 : tag, valueStart, stop, report);
    const node: ByteRegion = {
      id, start, end: stop - 1, name, summary,
      category: constructed ? 'metadata' : 'payload',
      colorIndex: constructed ? 2 : tag === 6 ? 5 : 4,
      fields: [
        { key: 'Tag', value: name, offset: start, length: lengthStart - start },
        { key: 'Length', value: String(length), offset: lengthStart, length: valueStart - lengthStart },
      ],
    };
    if (!constructed && stop > valueStart) {
      node.fields!.push({ key: 'Value', value: summary, offset: valueStart, length: stop - valueStart });
    }
    if (constructed) {
      node.children = [];
      let pos = valueStart;
      while (pos < stop) {
        if (depth >= 48 || count >= 4096) {
          report('TREE_LIMIT', 'Remaining children exceed the inspection limit.', pos, stop - 1);
          break;
        }
        const child = parseNode(pos, stop, depth + 1);
        node.children.push(child);
        pos = child.end + 1;
      }
    }
    return node;
  }

  let certificate = false;
  if (bytes.length) {
    const root = parseNode(0, bytes.length, 0);
    regions.push(root);
    certificate = annotateCertificate(bytes, root);
    if (root.end + 1 < bytes.length) {
      const start = root.end + 1;
      const end = bytes.length - 1;
      const message = 'Additional bytes follow the outer DER object.';
      diagnostics.push({ code: 'TRAILING_BYTES', severity: 'warning', message, start, end });
      regions.push({ id: 'overlay', name: 'Trailing bytes', category: 'trailer', colorIndex: 8, start, end, summary: message });
    }
  } else {
    diagnostics.push({ code: 'EMPTY_INPUT', severity: 'error', message: 'Expected an ASN.1 tag and length.' });
  }
  return {
    formatId: 'der',
    formatName: 'ASN.1 DER / X.509',
    summary: (certificate ? 'X.509 certificate' : 'ASN.1 DER') + ' · ' + count + ' TLV elements',
    regions, diagnostics,
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  };
}
