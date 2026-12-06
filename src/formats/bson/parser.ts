import type { ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hex2 } from '../../core/rangeIndex';

const types: Record<number, [string, ColorIndex]> = {
  1: ['Double', 3],
  2: ['String', 4],
  3: ['Document', 1],
  4: ['Array', 2],
  5: ['Binary', 7],
  6: ['Undefined', 8],
  7: ['ObjectId', 5],
  8: ['Boolean', 6],
  9: ['UTC datetime', 6],
  10: ['Null', 8],
  11: ['Regex', 4],
  12: ['DBPointer', 5],
  13: ['JavaScript', 4],
  14: ['Symbol', 4],
  15: ['Code with scope', 1],
  16: ['Int32', 3],
  17: ['Timestamp', 6],
  18: ['Int64', 3],
  19: ['Decimal128', 3],
  127: ['MaxKey', 8],
  255: ['MinKey', 8],
};

const maxNodes = 12000;
const maxDepth = 100;
const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

class InvalidValue extends Error {
  constructor(readonly code: string, message: string, readonly offset: number, readonly size = 1) {
    super(message);
  }
}

// All cursor limits are exclusive. Convert to inclusive bounds only at the UI boundary.
class Cursor {
  constructor(readonly bytes: Uint8Array, readonly view: DataView, public pos: number, readonly limit: number) {}

  take(size: number) {
    const start = this.pos;
    if (size < 0 || size > this.limit - start) {
      throw new InvalidValue('VALUE_BOUNDS', `Expected ${size} bytes with ${this.limit - start} available.`, start);
    }
    this.pos += size;
    return start;
  }

  int32() {
    return this.view.getInt32(this.take(4), true);
  }

  text(start: number, end: number) {
    // Validate in chunks so a large string needs only a small display preview.
    const decoder = end - start > 4096 ? new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }) : utf8;
    let preview = '';
    let pos = start;
    try {
      do {
        const next = Math.min(pos + 4096, end);
        const chunk = decoder.decode(this.bytes.subarray(pos, next), { stream: next < end });
        if (preview.length < 161) preview += chunk.slice(0, 161 - preview.length);
        pos = next;
      } while (pos < end);
    } catch {
      throw new InvalidValue('INVALID_UTF8', 'Invalid UTF-8 in BSON text.', pos, Math.min(4096, end - pos));
    }
    return preview.length > 160 ? preview.slice(0, 160) + '…' : preview;
  }

  cstring() {
    const start = this.pos;
    while (this.pos < this.limit && this.bytes[this.pos] !== 0) this.pos++;
    if (this.pos === this.limit) {
      throw new InvalidValue('CSTRING_TERMINATOR', 'Missing null terminator for a BSON cstring.', start, this.pos - start);
    }
    return this.text(start, this.pos++);
  }

  string() {
    const prefix = this.pos;
    const size = this.int32();
    if (size < 1 || size > this.limit - this.pos) {
      throw new InvalidValue('STRING_LENGTH', `String length ${size} falls outside its container.`, prefix, 4);
    }
    const start = this.take(size);
    if (this.bytes[this.pos - 1] !== 0) {
      throw new InvalidValue('STRING_TERMINATOR', 'String must end in a null byte.', this.pos - 1);
    }
    return this.text(start, this.pos - 1);
  }

  hex(size: number) {
    const start = this.take(size);
    return Array.from(this.bytes.subarray(start, this.pos), hex2).join('').toLowerCase();
  }
}

function field(key: string, value: string, offset: number, length: number): DecodedField {
  return { key, value, offset, length };
}

function scalar(tag: number, cursor: Cursor): string {
  const { bytes, view } = cursor;
  switch (tag) {
    case 1: return String(view.getFloat64(cursor.take(8), true));
    case 2:
    case 13:
    case 14: return cursor.string();
    case 5: {
      const prefix = cursor.pos;
      const size = cursor.int32();
      const subtype = bytes[cursor.take(1)];
      const start = cursor.take(size);
      if (subtype === 2 && (size < 4 || view.getInt32(start, true) !== size - 4)) {
        throw new InvalidValue('BINARY_LENGTH', 'Legacy binary lengths disagree.', prefix, 4);
      }
      return `${size} bytes · subtype 0x${hex2(subtype)}`;
    }
    case 7: return cursor.hex(12);
    case 8: {
      const pos = cursor.take(1);
      if (bytes[pos] > 1) throw new InvalidValue('BOOLEAN_VALUE', 'Expected boolean byte 0 or 1.', pos);
      return String(Boolean(bytes[pos]));
    }
    case 9: return view.getBigInt64(cursor.take(8), true) + ' ms since epoch';
    case 11: return `/${cursor.cstring()}/${cursor.cstring()}`;
    case 12: return `${cursor.string()} · ${cursor.hex(12)}`;
    case 16: return String(cursor.int32());
    case 17: {
      const pos = cursor.take(8);
      return `${view.getUint32(pos + 4, true)} s · increment ${view.getUint32(pos, true)}`;
    }
    case 18: return String(view.getBigInt64(cursor.take(8), true));
    case 19: return '0x' + cursor.hex(16) + ' (little-endian)';
    default: return types[tag][0]; // Null, Undefined, MinKey and MaxKey have no payload.
  }
}

export function parseBson(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  let count = 0;

  function report(error: InvalidValue) {
    if (!bytes.length) {
      diagnostics.push({ severity: 'error', code: error.code, message: error.message });
      return;
    }
    const start = Math.min(error.offset, bytes.length - 1);
    diagnostics.push({
      severity: 'error', code: error.code, message: error.message, start,
      end: Math.min(bytes.length - 1, start + Math.max(1, error.size) - 1),
    });
  }

  function document(cursor: Cursor, node: ByteRegion, depth: number, array = false) {
    const prefix = cursor.pos;
    const size = cursor.int32();
    node.fields!.push(field('Document length', String(size), prefix, 4));
    if (size < 5 || size > cursor.limit - prefix) {
      throw new InvalidValue('DOCUMENT_LENGTH', `Declared ${size} bytes with ${cursor.limit - prefix} available (minimum 5).`, prefix, 4);
    }

    const end = prefix + size - 1;
    cursor.pos = end + 1;
    if (depth > maxDepth) throw new InvalidValue('DEPTH_LIMIT', 'Document nesting exceeds the inspection limit.', prefix, 4);
    const body = new Cursor(bytes, view, prefix + 4, end);
    const children: ByteRegion[] = [];
    node.children = children;
    if (bytes[end] !== 0) {
      report(new InvalidValue('DOCUMENT_TERMINATOR', 'Expected 0x00 at the declared document end.', end));
    }
    node.fields!.push(field('Terminator', '0x' + hex2(bytes[end]), end, 1));

    while (body.pos < end) {
      const start = body.pos;
      const tag = bytes[body.pos++];
      let child: ByteRegion | undefined;
      try {
        if (++count > maxNodes) throw new InvalidValue('NODE_LIMIT', 'Document tree exceeds the inspection limit.', start);
        const type = types[tag];
        if (!type) throw new InvalidValue('ELEMENT_TAG', `Unexpected element tag 0x${hex2(tag)}.`, start);
        const key = body.cstring();
        if (array && key !== String(children.length)) {
          report(new InvalidValue('ARRAY_INDEX', `Expected array key "${children.length}".`, start + 1, body.pos - start - 1));
        }
        const valueStart = body.pos;
        child = {
          id: `element-${start}`, name: key, start, end: valueStart - 1,
          colorIndex: type[1], category: 'payload', summary: type[0],
          fields: [
            field('Type', `${type[0]} · 0x${hex2(tag)}`, start, 1),
            field('Key', key, start + 1, valueStart - start - 1),
          ],
        };
        children.push(child);
        if (tag === 3 || tag === 4) {
          document(body, child, depth + 1, tag === 4);
        } else if (tag === 15) {
          const total = body.int32();
          if (total < 14 || total > end - valueStart) {
            throw new InvalidValue('SCOPE_LENGTH', 'Invalid code-with-scope length.', valueStart, 4);
          }
          const scope = new Cursor(bytes, view, body.pos, valueStart + total);
          const codeStart = scope.pos;
          child.summary = scope.string();
          child.fields!.push(field('Code', child.summary, codeStart, scope.pos - codeStart));
          document(scope, child, depth + 1);
          if (scope.pos !== scope.limit) throw new InvalidValue('SCOPE_LENGTH', 'Scope ends before the declared length.', valueStart, 4);
          body.pos = scope.pos;
        } else {
          child.summary = scalar(tag, body);
          if (body.pos > valueStart) {
            child.fields!.push(field('Value', child.summary, valueStart, body.pos - valueStart));
          }
        }
        child.end = body.pos - 1;
      } catch (error) {
        if (!(error instanceof InvalidValue)) throw error;
        if (child) {
          child.end = end - 1;
          child.summary = error.message;
        }
        report(error);
        break; // Resume at the enclosing frame's known boundary.
      }
    }
    if (!node.summary || node.summary === 'Array' || node.summary === 'Document') {
      node.summary = `${children.length} ${array ? 'items' : 'fields'} · ${size} B`;
    }
  }

  const stream = new Cursor(bytes, view, 0, bytes.length);
  if (!bytes.length) report(new InvalidValue('EMPTY_BSON', 'Missing document length.', 0));
  while (stream.pos < stream.limit) {
    const start = stream.pos;
    const node: ByteRegion = {
      id: `document-${start}`, name: `Document ${regions.length + 1}`, start,
      end: bytes.length - 1, colorIndex: 1, category: 'payload', summary: '', fields: [],
    };
    regions.push(node);
    try {
      if (++count > maxNodes) throw new InvalidValue('NODE_LIMIT', 'Document tree exceeds the inspection limit.', start);
      document(stream, node, 0);
      node.end = stream.pos - 1;
    } catch (error) {
      if (!(error instanceof InvalidValue)) throw error;
      node.summary = error.message;
      report(error);
      break;
    }
  }

  return {
    formatId: 'bson', formatName: 'MongoDB BSON', regions, diagnostics,
    summary: `${regions.length} BSON document frame(s) · ${bytes.length} bytes`,
    bloat: regions.map(r => ({
      label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
    })),
  };
}

const foreignHeaders = [
  [0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10],
  Array.from(new TextEncoder().encode('SQLite format 3\0')),
  [0x00, 0x61, 0x73, 0x6d],
  [0x25, 0x50, 0x44, 0x46, 0x2d],
  [0x50, 0x4b, 3, 4],
  [0x50, 0x4b, 5, 6],
  [0x50, 0x4b, 7, 8],
  [0x7f, 0x45, 0x4c, 0x46],
];

export function detectBson(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.length < 5 || bytes[bytes.length - 1] !== 0) return false;
  if (!/\.bson$/i.test(fileName ?? '') && foreignHeaders.some(h => h.every((b, i) => bytes[i] === b))) return false;
  const firstSize = new DataView(bytes.buffer, bytes.byteOffset, 4).getInt32(0, true);
  if (firstSize < 5 || firstSize > bytes.length || bytes[firstSize - 1] !== 0) return false;
  return parseBson(bytes).diagnostics.length === 0;
}
