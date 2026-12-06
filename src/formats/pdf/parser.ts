import type { ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';

const decoder = new TextDecoder('latin1');

export function detectPdf(bytes: Uint8Array) {
  return [37, 80, 68, 70, 45].every((byte, i) => bytes[i] === byte);
}

export function parsePdf(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  let version = '';
  let object: ByteRegion | undefined;
  let section: ByteRegion | undefined;
  let length: number | undefined;
  let eof = -1;
  let count = 0;
  const indexes = new Set<number>();

  function add(name: string, start: number, end: number, category: ByteRegion['category'],
    colorIndex: ByteRegion['colorIndex'], summary: string) {
    const region: ByteRegion = { id: category + '-' + start, name, start, end, category, colorIndex, summary };
    regions.push(region);
    return region;
  }

  function warn(code: string, message: string, start: number) {
    diagnostics.push({ severity: 'warning', code, message, start: bytes.length ? start : undefined });
  }

  let pos = 0;
  let pointer = false;
  while (pos < bytes.length && regions.length + diagnostics.length < 10000) {
    const start = pos;
    while (pos < bytes.length && bytes[pos] !== 10 && bytes[pos] !== 13) pos++;
    const end = pos;
    if (bytes[pos] === 13) pos++;
    if (bytes[pos] === 10) pos++;
    const raw = decoder.decode(bytes.subarray(start, Math.min(start + 8192, end)));
    const line = raw.trim();
    if (!start && /^%PDF-\d\.\d$/.test(line)) {
      version = line.slice(5);
      const header = add('Header', start, end - 1, 'header', 1, 'PDF ' + version);
      header.fields = [{ key: 'Version', value: version, offset: 5, length: 3 }];
      continue;
    }
    if (object) {
      object.end = pos - 1;
      const size = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(line);
      if (size) length = Number(size[1]);
      const author = /\/Author\s*\(([^()]*)\)/.exec(line);
      if (author) {
        object.summary = 'Author · ' + author[1];
        warn('retained-author', 'Readable author metadata: ' + author[1], start + raw.indexOf('/Author'));
      }
      if (line === 'stream') {
        const payload = pos;
        if (length !== undefined) pos = Math.min(bytes.length, pos + length);
        else {
          while (pos < bytes.length && !(bytes[pos] === 101 &&
            decoder.decode(bytes.subarray(pos, pos + 9)) === 'endstream')) pos++;
        }
        if (pos > payload) add('Stream payload', payload, pos - 1, 'payload', 4, (pos - payload) + ' encoded bytes');
        object.end = Math.max(object.end, pos - 1);
      }
      if (/\bendobj$/.test(line)) object = undefined;
      continue;
    }
    const match = /^(\d+)\s+(\d+)\s+obj\b/.exec(line);
    if (match) {
      count++;
      object = add('Object ' + match[1] + ' · ' + match[2], start, pos - 1, 'metadata', 2, 'Indirect object');
      length = undefined;
      section = undefined;
      if (/\bendobj$/.test(line)) object = undefined;
    } else if (line === 'xref') {
      indexes.add(start);
      section = add('Cross-reference table', start, pos - 1, 'index', 3, 'Object offsets and generations');
    } else if (line === 'trailer') {
      section = add('Trailer', start, pos - 1, 'trailer', 6, 'Document root and revision pointer');
    } else if (line === '%%EOF') {
      eof = pos;
      if (section) section.end = pos - 1;
      section = undefined;
    } else {
      if (section) section.end = pos - 1;
      if (pointer && !indexes.has(Number(line))) warn('xref-target', 'Pointer does not identify a scanned classic xref table.', start);
      pointer = line === 'startxref';
    }
  }
  if (pos < bytes.length) warn('scan-limit', 'Structure scan limit reached.', pos);
  if (!version) warn('header', 'Missing or malformed PDF version.', 0);
  if (object) warn('open-object', 'Object has no closing endobj.', object.start);
  if (eof < 0) warn('missing-eof', 'Missing document end marker.', Math.max(0, pos - 1));
  else if (eof < pos && bytes.subarray(eof, pos).some(b => b > 32)) {
    add('Trailing data', eof, pos - 1, 'padding', 8, 'Bytes retained after the final EOF marker');
    warn('after-eof', 'Additional content follows the final PDF revision.', eof);
  }
  return {
    formatId: 'pdf', formatName: 'PDF Document', summary: `PDF ${version} · ${count} indirect objects`,
    regions, diagnostics, bloat: regions.filter(r => r.category === 'padding').map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
