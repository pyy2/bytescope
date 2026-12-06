import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

const latin = new TextDecoder('latin1');
const space = (b: number) => b === 0 || b === 9 || b === 10 || b === 12 || b === 13 || b === 32;
const eol = (b: number) => b === 13 || b === 10;
const delimiter = (b: number) => b === undefined || space(b) || '()<>[]{}/%'.includes(String.fromCharCode(b));
const uint = (s: string) => /^\d+$/.test(s) && Number.isSafeInteger(Number(s));
const preview = (b: Uint8Array, s: number, e: number) =>
  latin.decode(b.subarray(s, Math.min(e, s + 256))) + (e - s > 256 ? '…' : '');
const matches = (b: Uint8Array, p: number, s: string) => {
  for (let i = 0; i < s.length; i++) if (b[p + i] !== s.charCodeAt(i)) return false;
  return true;
};

export function detectPdf(bytes: Uint8Array, _fileName?: string) {
  return matches(bytes, 0, '%PDF-');
}

// Token ends are exclusive until published as ByteRegions.
interface Token { text: string; start: number; end: number }
const field = (key: string, t: Token): DecodedField => ({
  key, value: t.text, offset: t.start, length: t.end - t.start,
});

class Reader {
  pos = 0;
  count = 0;
  constructor(readonly bytes: Uint8Array) {}

  token(): Token {
    const b = this.bytes;
    let p = this.pos;
    while (p < b.length) {
      if (space(b[p])) { p++; continue; }
      if (b[p] !== 37) break;
      const start = p;
      while (p < b.length && !eol(b[p])) p++;
      let prefix = start - 1;
      while (prefix >= 0 && !eol(b[prefix]) && space(b[prefix])) prefix--;
      if ((prefix < 0 || eol(b[prefix])) && matches(b, start, '%%EOF') && b.subarray(start + 5, p).every(space)) {
        if (this.count >= 60000) return { start, end: start, text: '' };
        this.count++;
        this.pos = p;
        return { start, end: start + 5, text: '%%EOF' };
      }
    }
    const start = p;
    if (start === b.length || this.count >= 60000) {
      this.pos = start;
      return { start, end: start, text: '' };
    }
    this.count++;
    const ch = b[p++];
    if (ch === 40) {
      let depth = 1;
      while (depth && p < b.length) {
        const c = b[p++];
        if (c === 92) p = Math.min(b.length, p + 1);
        else if (c === 40) depth++;
        else if (c === 41) depth--;
      }
    } else if ((ch === 60 || ch === 62) && b[p] === ch) {
      p++;
    } else if (ch === 60) {
      while (p < b.length && b[p++] !== 62) { /* hex string */ }
    } else if (ch === 47 || !delimiter(ch)) {
      while (!delimiter(b[p])) p++;
    }
    this.pos = p;
    let text = preview(b, start, p);
    if (ch === 47) text = text.replace(/#([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
    return { text, start, end: p };
  }

  value(): Token {
    const t = this.token();
    if (t.text === '[' || t.text === '<<') {
      let depth = 1;
      while (depth) {
        const next = this.token().text;
        if (!next) break;
        if (next === '[' || next === '<<') depth++;
        if (next === ']' || next === '>>') depth--;
      }
    } else if (uint(t.text)) {
      const gen = this.token();
      if (!uint(gen.text) || this.token().text !== 'R') {
        this.pos = t.end;
        return t;
      }
      return { ...t, end: this.pos, text: `${t.text} ${gen.text} R` };
    } else return t;
    return { ...t, end: this.pos, text: preview(this.bytes, t.start, this.pos) };
  }
}

function displayString(raw: string) {
  if (/^<[0-9a-f\s]*>$/i.test(raw)) {
    const hex = raw.slice(1, -1).replace(/\s/g, '');
    const units = Uint8Array.from(hex.match(/.{1,2}/g) ?? [], pair => parseInt(pair.padEnd(2, '0'), 16));
    if (units[0] === 0xfe && units[1] === 0xff) return new TextDecoder('utf-16be').decode(units);
    return latin.decode(units);
  }
  if (!raw.startsWith('(') || !raw.endsWith(')')) return raw;
  return raw.slice(1, -1).replace(/\\(\r\n|[\r\n]|[0-7]{1,3}|.)/gs, (_, c: string) => {
    if (eol(c.charCodeAt(0))) return '';
    if (/^[0-7]/.test(c)) return String.fromCharCode(parseInt(c, 8) & 255);
    return ({ n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' })[c] ?? c;
  });
}

export interface XrefEntry {
  number: number;
  gen: number;
  offset: number;
  used: boolean;
  start: number;
  end: number;
  region: ByteRegion;
  target?: ByteRegion;
}

export interface PdfData {
  entries: XrefEntry[];
  objects: ByteRegion[];
  revisions: ByteRegion[];
}

export function parsePdf(bytes: Uint8Array): ParsedFile {
  const r = new Reader(bytes);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: PdfData = { entries: [], objects: [], revisions: [] };
  const objectsAt = new Map<number, { num: number; gen: number; region: ByteRegion }>();
  const previous = new Map<string, ByteRegion>();
  const tables = new Set<number>();
  const pointers: Token[] = [];
  let eof = -1;
  let version = '';
  let sawPointer = false;

  function region(name: string, start: number, end: number, category: ByteRegion['category'],
    colorIndex: ByteRegion['colorIndex'], summary: string): ByteRegion {
    const item = { id: category + '-' + start, name, start, end, category, colorIndex, summary, fields: [] };
    regions.push(item);
    return item;
  }

  function warn(code: string, message: string, start: number, end = start) {
    if (!bytes.length) diagnostics.push({ severity: 'warning', code, message });
    else diagnostics.push({
      severity: 'warning', code, message,
      start: Math.min(start, bytes.length - 1), end: Math.min(end, bytes.length - 1),
    });
  }

  if (detectPdf(bytes)) {
    while (r.pos < bytes.length && !eol(bytes[r.pos])) r.pos++;
    const line = preview(bytes, 0, r.pos);
    version = /^%PDF-(\d\.\d)[ \t]*$/.exec(line)?.[1] ?? '';
    const header = region('Header', 0, r.pos - 1, 'header', 1, 'PDF ' + version);
    if (version) header.fields!.push(field('Version', { text: version, start: 5, end: 8 }));
  }
  if (!version) warn('header', 'Missing or malformed PDF version.', 0);

  function dictionary(owner: ByteRegion) {
    const values = new Map<string, Token>();
    while (r.pos < bytes.length) {
      const key = r.token();
      if (!key.text.startsWith('/')) {
        if (key.text !== '>>') {
          warn('dictionary', 'Expected a dictionary key or closing >>.', key.start);
          r.pos = key.start;
        }
        break;
      }
      const value = r.value();
      if (!value.text) break;
      const name = key.text.slice(1);
      values.set(name, value);
      owner.fields!.push({ ...field(name, value), value: displayString(value.text) });
      if (['Author', 'Subject', 'Creator', 'Title', 'Keywords'].includes(name)
        && (value.text.startsWith('(') || /^<(?!<)/.test(value.text))) {
        warn('retained-' + name.toLowerCase(), `Readable /${name} metadata: ${displayString(value.text)}`,
          value.start, value.end - 1);
      }
      if (name === 'Subtype' && value.text === '/Redact') {
        warn('redact-annotation', 'Redaction annotation present. Inspect the underlying page content.', value.start, value.end - 1);
      }
    }
    owner.end = Math.max(owner.end, r.pos - 1);
    return values;
  }

  function stream(values: Map<string, Token>) {
    while (bytes[r.pos] === 32 || bytes[r.pos] === 9) r.pos++;
    if (!eol(bytes[r.pos])) warn('stream-eol', 'Expected a line break after stream.', r.pos);
    if (bytes[r.pos] === 13) r.pos++;
    if (bytes[r.pos] === 10) r.pos++;
    const start = r.pos;
    const length = values.get('Length');
    const size = length && uint(length.text) ? Number(length.text) : undefined;
    let end = start + (size ?? 0);
    let marker = end;
    if (bytes[marker] === 13) marker++;
    if (bytes[marker] === 10) marker++;
    const terminates = (p: number) => matches(bytes, p, 'endstream') && delimiter(bytes[p + 9]);
    if (size === undefined || !terminates(marker)) {
      if (size !== undefined && length) warn('stream-length', 'Declared /Length misses endstream.', length.start, length.end - 1);
      if (size === undefined) diagnostics.push({
        severity: 'info', code: 'inferred-stream-end', message: 'Stream extent inferred from endstream without a direct /Length.',
        start: length?.start ?? Math.max(0, start - 1), end: (length?.end ?? start) - 1,
      });
      marker = start;
      while (marker < bytes.length && !((marker === start || eol(bytes[marker - 1])) && terminates(marker))) marker++;
      end = marker;
      if (marker === bytes.length) warn('open-stream', 'Stream has no closing endstream.', start);
      else {
        if (end > start && bytes[end - 1] === 10) end--;
        if (end > start && bytes[end - 1] === 13) end--;
      }
    }
    if (end > start) {
      const filter = values.get('Filter')?.text ?? 'unfiltered';
      const payload = region('Stream payload', start, end - 1, 'payload', 4, `${end - start} bytes · ${filter}`);
      payload.fields = [{ key: 'Stored bytes', value: String(end - start) }, { key: 'Encoding', value: filter }];
      if (!values.has('Filter') && !values.has('Type')) {
        payload.fields.push({ key: 'Preview', value: preview(bytes, start, end), offset: start, length: Math.min(256, end - start) });
      }
    }
    r.pos = Math.min(bytes.length, marker + 9);
  }

  function object(num: Token, gen: Token) {
    const id = `${Number(num.text)} ${Number(gen.text)}`;
    const item = region(`Object ${num.text} · ${gen.text}`, num.start, r.pos - 1, 'metadata', 2, 'Indirect object');
    item.fields!.push(field('Object number', num), field('Generation', gen));
    data.objects.push(item);
    objectsAt.set(num.start, { num: Number(num.text), gen: Number(gen.text), region: item });
    const older = previous.get(id);
    if (older) warn('earlier-object', `Earlier definition of ${id} remains readable in the file.`, older.start, older.end);
    previous.set(id, item);
    let values = new Map<string, Token>();
    for (;;) {
      const token = r.token();
      if (token.text === 'endobj') break;
      if (!token.text || ['xref', 'trailer', 'startxref', '%%EOF'].includes(token.text)) {
        r.pos = token.start;
        warn('open-object', 'Indirect object has no closing endobj.', item.start);
        break;
      }
      if (token.text === '<<') {
        values = dictionary(item);
        item.summary = values.get('Type')?.text ?? 'Indirect dictionary';
        if (item.summary === '/XRef') {
          tables.add(item.start);
          diagnostics.push({ severity: 'info', code: 'xref-stream', message: 'Xref stream identified. Its lookup rows are stored in the stream payload.',
            start: item.start, end: item.end });
        }
        if (item.summary === '/Metadata' && values.get('Subtype')?.text === '/XML') {
          warn('xmp-metadata', 'Embedded XMP packet may retain document history or identifying metadata.', item.start, item.end);
        }
      }
      if (token.text === 'stream') stream(values);
    }
    item.end = r.pos - 1;
  }

  function xref(t: Token) {
    tables.add(t.start);
    const table = region('Cross-reference table', t.start, t.end - 1, 'index', 3, 'Classic xref');
    const before = data.entries.length;
    for (;;) {
      const first = r.token();
      if (!uint(first.text)) { r.pos = first.start; break; }
      const count = r.token();
      if (!uint(count.text)) {
        warn('xref-count', 'Invalid xref subsection count.', first.start);
        r.pos = count.start;
        break;
      }
      table.fields!.push(field('First object', first), field('Entry count', count));
      table.end = count.end - 1;
      for (let i = 0; i < Number(count.text); i++) {
        const offset = r.token();
        const gen = r.token();
        const state = r.token();
        if (!/^\d{10}$/.test(offset.text) || !/^\d{5}$/.test(gen.text) || !/^[nf]$/.test(state.text)) {
          warn('xref-row', 'Malformed or missing xref entry.', offset.start);
          r.pos = offset.start;
          return;
        }
        const number = Number(first.text) + i;
        const used = state.text === 'n';
        const entry: ByteRegion = {
          id: 'row-' + offset.start, name: `Xref entry ${number}`, category: 'index', colorIndex: 3,
          start: offset.start, end: state.end - 1, summary: used ? 'In use' : 'Free entry',
          fields: [field(used ? 'Object offset' : 'Next free object', offset), field('Generation', gen), field('State', state)],
        };
        (table.children ??= []).push(entry);
        data.entries.push({ number, gen: Number(gen.text), offset: Number(offset.text), used,
          start: entry.start, end: entry.end, region: entry });
        table.end = state.end - 1;
      }
    }
    table.summary = `${data.entries.length - before} cross-reference entries`;
  }

  for (;;) {
    const t = r.token();
    if (!t.text) break;
    if (uint(t.text)) {
      const gen = r.token();
      if (uint(gen.text) && r.token().text === 'obj') object(t, gen);
      else r.pos = t.end;
    } else if (t.text === 'xref') xref(t);
    else if (t.text === 'trailer') {
      const trailer = region('Trailer', t.start, t.end - 1, 'trailer', 6, 'Revision dictionary');
      if (r.token().text === '<<') {
        const prev = dictionary(trailer).get('Prev');
        if (prev) pointers.push(prev);
      } else {
        warn('trailer-dict', 'Expected a trailer dictionary.', t.start);
        r.pos = t.end;
      }
    } else if (t.text === 'startxref') {
      const dest = r.token();
      const item = region('Index pointer', t.start, t.end - 1, 'index', 5, 'Offset of the revision index');
      if (uint(dest.text)) {
        pointers.push(dest);
        item.fields!.push(field('startxref', dest));
        item.end = dest.end - 1;
        sawPointer = true;
      } else {
        warn('xref-target', 'Missing numeric startxref offset.', t.start);
        r.pos = t.end;
      }
    } else if (t.text === '%%EOF') {
      if (!sawPointer) warn('missing-startxref', 'Revision ends without a startxref offset.', t.start);
      sawPointer = false;
      data.revisions.push(region('Revision end', t.start, t.end - 1, 'trailer', 7, `Revision ${data.revisions.length + 1}`));
      eof = r.pos;
    }
  }
  for (const row of data.entries) {
    if (!row.used) continue;
    const target = objectsAt.get(row.offset);
    if (target?.num === row.number && target.gen === row.gen) row.target = target.region;
    else warn('xref-entry-target', `Entry ${row.number} points to ${row.offset}, which does not match its object header.`, row.start, row.end);
  }
  for (const p of pointers) {
    if (!uint(p.text) || !tables.has(Number(p.text))) warn('xref-target', 'Offset does not identify a scanned xref index.', p.start, p.end - 1);
  }
  if (r.count >= 60000) warn('scan-limit', 'Structure scan reached its token limit.', r.pos);
  else if (eof < 0) warn('missing-eof', 'Missing document end marker.', bytes.length - 1);
  else {
    while (eof < bytes.length && space(bytes[eof])) eof++;
    if (eof < bytes.length) {
      region('Trailing data', eof, bytes.length - 1, 'padding', 8, 'Content after the final revision');
      warn('after-eof', 'Additional content follows the final PDF revision.', eof, bytes.length - 1);
    }
  }
  return {
    formatId: 'pdf', formatName: 'PDF Document', summary: `PDF ${version || '?'} · ${data.objects.length} indirect objects`,
    regions, diagnostics, data,
    bloat: regions.filter(r => r.category === 'padding').map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}
