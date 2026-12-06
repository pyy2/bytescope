import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

export const BLOCK = 512;
const decoder = new TextDecoder();
const entryTypes: Record<string, string> = {
  '0': 'Regular file', '1': 'Hard link', '2': 'Symbolic link', '3': 'Character device',
  '4': 'Block device', '5': 'Directory', '6': 'FIFO', '7': 'Contiguous file',
  x: 'PAX entry metadata', g: 'PAX global metadata', L: 'GNU long name', K: 'GNU long link',
  S: 'GNU sparse file',
};

export function detectTar(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[257] === 117 && bytes[258] === 115 && bytes[259] === 116
    && bytes[260] === 97 && bytes[261] === 114 && (bytes[262] === 0 || bytes[262] === 32);
}

function permissions(mode: number) {
  const glyphs = [...'rwxrwxrwx'].map((ch, i) => mode & (0o400 >> i) ? ch : '-');
  for (const [i, bit, letter] of [[2, 0o4000, 's'], [5, 0o2000, 's'], [8, 0o1000, 't']] as const) {
    if (mode & bit) glyphs[i] = glyphs[i] === 'x' ? letter : letter.toUpperCase();
  }
  return `${mode.toString(8).padStart(4, '0')} · ${glyphs.join('')}`;
}

type Report = (code: string, message: string, start: number, end: number) => void;

// PAX "size" changes where the next physical header begins. Other attributes
// describe the logical member and do not affect this USTAR byte map.
interface PaxFraming { size?: number | null }
const sizeKey = new TextEncoder().encode('size=');

function readPaxFraming(body: Uint8Array, attributes: PaxFraming): number | undefined {
  for (let pos = 0; pos < body.length;) {
    let key = pos;
    let length = 0;
    while (body[key] >= 48 && body[key] <= 57) {
      length = length * 10 + body[key++] - 48;
      if (length > body.length - pos) return pos;
    }
    const end = pos + length;
    if (body[key++] !== 32 || end <= key || body[end - 1] !== 10) return pos;
    if (key + sizeKey.length < end && sizeKey.every((b, i) => body[key + i] === b)) {
      const value = key + sizeKey.length;
      let size = 0;
      for (let i = value; i < end - 1; i++) {
        if (body[i] < 48 || body[i] > 57) return i;
        size = size * 10 + body[i] - 48;
        if (!Number.isSafeInteger(size)) return i;
      }
      attributes.size = value === end - 1 ? null : size;
    }
    pos = end;
  }
}

function readHeader(header: Uint8Array, start: number, report: Report) {
  const fields: DecodedField[] = [];
  function field(key: string, offset: number, length: number, value: string) {
    fields.push({ key, value, offset: start + offset, length });
  }
  function stringAt(key: string, offset: number, length: number) {
    const view = header.subarray(offset, offset + length);
    const nul = view.indexOf(0);
    const value = decoder.decode(nul < 0 ? view : view.subarray(0, nul));
    field(key, offset, length, value || '—');
    return value;
  }
  function numeric(key: string, offset: number, length: number,
    display: (n: number) => string = String, optional = false) {
    const raw = header.subarray(offset, offset + length);
    let value: number | undefined;
    if (optional && raw.every(b => b === 0 || b === 32)) {
      field(key, offset, length, 'Unused');
      return;
    }
    if ((raw[0] & 128) && key !== 'Checksum') {
      // Base-256 extension: the bits below the encoding flag form a signed integer.
      let n = BigInt((raw[0] & 127) - ((raw[0] & 64) ? 128 : 0));
      for (let i = 1; i < length; i++) n = (n << 8n) + BigInt(raw[i]);
      value = Number(n);
      if (!Number.isSafeInteger(value) || (value < 0 && key !== 'Mtime')) {
        report('numeric-range', `${key} is outside the supported range (${n}).`, start + offset, start + offset + length - 1);
        value = undefined;
      }
    } else {
      const digits = /^ *([0-7]+)[\0 ]*$/.exec(String.fromCharCode(...raw));
      if (digits) value = parseInt(digits[1], 8);
      else report('invalid-octal', `Invalid octal ${key}.`, start + offset, start + offset + length - 1);
    }
    field(key, offset, length, value === undefined ? 'Invalid' : display(value));
    return value;
  }

  const name = stringAt('Name', 0, 100);
  numeric('Mode', 100, 8, permissions);
  numeric('UID', 108, 8);
  numeric('GID', 116, 8);
  const size = numeric('Size', 124, 12);
  numeric('Mtime', 136, 12, seconds => {
    const date = new Date(seconds * 1000);
    return Number.isNaN(date.valueOf()) ? String(seconds) : `${seconds} · ${date.toISOString()}`;
  });
  let sum = 0;
  let signedSum = 0;
  for (let i = 0; i < BLOCK; i++) {
    const byte = i >= 148 && i < 156 ? 32 : header[i];
    sum += byte;
    signedSum += byte > 127 ? byte - 256 : byte;
  }
  const stored = numeric('Checksum', 148, 8, n => `${n} stored · ${sum} computed`);
  if (stored !== undefined && stored !== sum) {
    const legacy = stored === signedSum;
    report(legacy ? 'signed-checksum' : 'checksum', legacy ? 'Legacy signed-byte checksum.' :
      `Stored checksum ${stored} differs from the unsigned sum ${sum}.`, start + 148, start + 155);
  }
  const flag = String.fromCharCode(header[156] || 48);
  const type = entryTypes[flag] ?? 'Unknown type';
  field('Type', 156, 1, `${header[156] ? flag : 'NUL'} · ${type}`);
  if (!entryTypes[flag]) report('unknown-type', 'Unrecognized type flag.', start + 156, start + 156);
  const target = stringAt('Link target', 157, 100);
  if ((flag === '1' || flag === '2') && !target) {
    report('missing-target', `${type} has an empty target.`, start + 157, start + 256);
  }
  const gnu = header[262] === 32 && detectTar(header);
  stringAt('Magic', 257, 6);
  if (!detectTar(header)) report('magic', 'Missing USTAR signature.', start + 257, start + 262);
  const version = stringAt('Version', 263, 2);
  if (gnu ? header[263] !== 32 || header[264] !== 0 : version !== '00') {
    report('version', 'Unexpected header version.', start + 263, start + 264);
  }
  stringAt('Owner', 265, 32);
  stringAt('Group', 297, 32);
  const optional = flag !== '3' && flag !== '4';
  numeric('Device major', 329, 8, String, optional);
  numeric('Device minor', 337, 8, String, optional);
  let path = name;
  if (gnu) {
    field('GNU extensions', 345, 167, 'Old GNU header layout');
  } else {
    const prefix = stringAt('Prefix', 345, 155);
    if (prefix) path = prefix + '/' + name;
    const first = header.subarray(500).findIndex(b => b !== 0);
    field('Reserved', 500, 12, first < 0 ? 'Zero-filled' : 'Nonzero bytes');
    if (first >= 0) report('reserved', 'Unused USTAR header bytes contain data.', start + 500 + first, start + 511);
  }
  if (!name) report('empty-name', 'Archive member has an empty name.', start, start + 99);
  return { path, flag, type, size, fields };
}

export function parseTar(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const length = bytes.length;
  const globalPax: PaxFraming = {};
  const memberPax: PaxFraming = {};
  let pos = 0;
  let entries = 0;

  const report: Report = (code, message, start, end) => {
    diagnostics.push({ code, message, severity: 'warning', ...(length ? { start, end } : {}) });
  };
  function region(name: string, category: ByteRegion['category'], colorIndex: ByteRegion['colorIndex'],
    start: number, limit: number, summary: string, fields?: DecodedField[]) {
    const end = Math.min(length, limit) - 1;
    if (start <= end) regions.push({ id: 'tar-' + start, name, category, colorIndex, start, end, summary, fields });
  }

  while (pos < length) {
    const header = bytes.subarray(pos, pos + BLOCK);
    if (header.length < BLOCK) {
      region('Partial header', 'header', 1, pos, length, `${header.length} of 512 header bytes.`);
      report('short-header', 'Incomplete 512-byte header block.', pos, length - 1);
      break;
    }
    if (header.every(b => b === 0)) {
      const next = pos + BLOCK;
      const second = bytes.subarray(next, next + BLOCK);
      const nonzero = second.findIndex(b => b !== 0);
      const sawEnd = second.length === BLOCK && nonzero < 0;
      const tail = nonzero < 0 ? next + second.length : next;
      if (!sawEnd) {
        const at = nonzero < 0 ? length - 1 : next + nonzero;
        report('missing-end', 'Expected a second complete zero block.', at, at);
      }
      region('End marker', 'trailer', 4, pos, tail,
        sawEnd ? 'Two consecutive zero blocks.' : `${tail - pos} of 1024 terminator bytes.`);
      const extra = bytes.subarray(tail).findIndex(b => b !== 0);
      region(extra < 0 ? 'Record padding' : 'Trailing data', extra < 0 ? 'padding' : 'trailer',
        extra < 0 ? 6 : 8, tail, length, `${length - tail} bytes after the zero blocks.`);
      if (extra >= 0) report('trailing-data', 'Nonzero data follows the end marker.', tail + extra, length - 1);
      if (sawEnd && length % BLOCK) report('partial-block', 'Partial trailing record block.', length - length % BLOCK, length - 1);
      break;
    }
    // Bound the decoded object graph even for archives of millions of empty members.
    if (entries === 4096) {
      report('entry-limit', 'Inspection stopped after 4096 member headers.', pos, pos + BLOCK - 1);
      region('Unparsed remainder', 'payload', 8, pos, length, 'Member inspection limit reached.');
      break;
    }
    const { path, flag, type, size, fields } = readHeader(header, pos, report);
    region(path || 'Unnamed entry', 'header', 1, pos, pos + BLOCK, `${type} · ${path}`, fields);
    entries++;
    const body = pos + BLOCK;
    // POSIX links, devices, directories and FIFOs have no physical data blocks.
    const noBody = '123456'.includes(flag);
    if (noBody && size && flag !== '5') report('unexpected-size', `${type} has a nonzero size.`, pos + 124, pos + 135);
    const isPax = flag === 'x' || flag === 'g';
    const override = memberPax.size === undefined ? globalPax.size : memberPax.size;
    const physicalSize = isPax ? size : override ?? size;
    const bodySize = noBody ? 0 : physicalSize;
    if (bodySize === undefined || flag === 'S') {
      if (flag === 'S') report('sparse-layout', 'GNU sparse continuation blocks require a sparse reader.', pos + 156, pos + 156);
      region('Unparsed remainder', 'payload', 8, body, length, 'Next header offset is unknown.');
      break;
    }
    const end = body + Math.min(bodySize, length - body);
    region(isPax ? 'PAX attributes' : 'File data', isPax ? 'metadata' : 'payload', isPax ? 2 : 3,
      body, end, `${path} · ${bodySize} declared bytes.`);
    if (bodySize > length - body) {
      report('short-entry', `Only ${end - body} of ${bodySize} payload bytes remain.`, pos + 124, pos + 135);
      break;
    }
    const aligned = end + (BLOCK - bodySize % BLOCK) % BLOCK;
    region('Block padding', 'padding', 6, end, aligned, `Alignment for ${path} · ${aligned - end} bytes expected.`);
    const extra = bytes.subarray(end, aligned).findIndex(b => b !== 0);
    if (extra >= 0) report('dirty-padding', 'Nonzero byte in member alignment padding.', end + extra, end + extra);
    if (aligned > length) {
      report('short-entry', `Missing ${aligned - length} bytes of block padding.`, length - 1, length - 1);
      break;
    }
    if (isPax) {
      const invalid = readPaxFraming(bytes.subarray(body, end), flag === 'x' ? memberPax : globalPax);
      if (invalid !== undefined) {
        report('invalid-pax', 'Invalid PAX record length or size override.', body + invalid, body + invalid);
        region('Unparsed remainder', 'payload', 8, aligned, length, 'PAX size override is unknown.');
        break;
      }
    } else {
      delete memberPax.size;
    }
    pos = aligned;
  }
  if (pos === length) {
    report('missing-end', 'Expected two consecutive zero blocks.', Math.max(0, length - 1), length - 1);
  }
  return {
    formatId: 'tar', formatName: 'TAR Archive', summary: `${entries} member headers · ${Math.ceil(length / BLOCK)} blocks`,
    diagnostics, regions, bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
