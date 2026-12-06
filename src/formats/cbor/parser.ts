import type { ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';

export const majorNames = [
  'Unsigned integer', 'Negative integer', 'Byte string', 'Text string',
  'Array', 'Map', 'Semantic tag', 'Simple / float',
];

const tagNames: Record<string, string> = {
  0: 'Date/time string',
  1: 'Epoch date/time',
  2: 'Unsigned bignum',
  3: 'Negative bignum',
  16: 'COSE_Encrypt0',
  17: 'COSE_Mac0',
  18: 'COSE_Sign1',
  96: 'COSE_Encrypt',
  97: 'COSE_Mac',
  98: 'COSE_Sign',
  55799: 'Self-described CBOR',
};

const coseFields: Record<string, string[]> = {
  16: ['Protected headers', 'Unprotected headers', 'Ciphertext'],
  17: ['Protected headers', 'Unprotected headers', 'Payload', 'MAC tag'],
  18: ['Protected headers', 'Unprotected headers', 'Payload', 'Signature'],
  96: ['Protected headers', 'Unprotected headers', 'Ciphertext', 'Recipients'],
  97: ['Protected headers', 'Unprotected headers', 'Payload', 'MAC tag', 'Recipients'],
  98: ['Protected headers', 'Unprotected headers', 'Payload', 'Signatures'],
};

export interface CborNode extends ByteRegion {
  major: number;
  ai: number;
  headSize: number;
  children: CborNode[];
}

const MAX_ITEMS = 8192;
const MAX_DEPTH = 64;

function halfFloat(bits: number) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >> 10) & 31;
  const fraction = bits & 1023;
  if (exponent === 31) return fraction ? NaN : sign * Infinity;
  if (exponent === 0) return sign * fraction * 2 ** -24;
  return sign * (1 + fraction / 1024) * 2 ** (exponent - 15);
}

// Validate the entire payload while retaining only a short preview.
function textPreview(bytes: Uint8Array) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let preview = '';
  for (let i = 0; i < bytes.length; i += 4096) {
    const part = decoder.decode(bytes.subarray(i, i + 4096), { stream: true });
    if (preview.length < 121) preview += part.slice(0, 121 - preview.length);
  }
  decoder.decode();
  return JSON.stringify(preview.slice(0, 120)) + (preview.length > 120 ? '…' : '');
}

function describeTag(node: CborNode, tag: string, bytes: Uint8Array) {
  const child = node.children[0];
  if (tag === '0' && child.major === 3) return child.summary;
  if (tag === '1' && [0, 1, 7].includes(child.major)) {
    const date = new Date(Number(child.summary) * 1000);
    if (Number.isFinite(date.getTime())) return date.toISOString();
  }
  if ((tag === '2' || tag === '3') && child.major === 2) {
    const chunks = child.ai === 31 ? child.children : [child];
    let size = 0;
    let magnitude = 0n;
    for (const chunk of chunks) {
      const start = chunk.start + chunk.headSize;
      size += chunk.end + 1 - start;
      if (size <= 64) {
        for (let i = start; i <= chunk.end; i++) magnitude = magnitude * 256n + BigInt(bytes[i]);
      }
    }
    if (size > 64) return `${size}-byte magnitude`;
    return String(tag === '2' ? magnitude : -1n - magnitude);
  }
  return '';
}

export function parseCbor(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const diagnostics: FormatDiagnostic[] = [];
  let cursor = 0;
  let count = 0;
  let stopped = false;

  function fail(code: string, message: string, start: number, end = start) {
    diagnostics.push({ severity: 'error', code, message, start, end });
    stopped = true;
  }

  function readItem(role: string, depth: number): CborNode {
    const start = cursor;
    const initial = bytes[cursor++];
    const major = initial >> 5;
    const ai = initial & 31;
    const node: CborNode = {
      id: `cbor-${start}`, start, end: start, major, ai, headSize: 1,
      name: `${role} · ${majorNames[major]}`, summary: 'Incomplete item',
      colorIndex: (major + 1) as ColorIndex,
      category: major === 6 ? 'metadata' : 'payload',
      fields: [
        { key: 'Major type', value: `${major} (${majorNames[major]})`, offset: start, length: 1 },
        { key: 'Additional information', value: String(ai), offset: start, length: 1 },
      ],
      children: [],
    };
    count++;
    const indefinite = ai === 31;
    if (ai >= 28 && ai <= 30) {
      fail('RESERVED_AI', `Additional information ${ai} is reserved.`, start);
      return node;
    }
    if (indefinite && (major < 2 || major > 5)) {
      fail('INVALID_INDEFINITE', initial === 255 ? 'Unexpected break.' : 'Illegal indefinite length.', start);
      return node;
    }

    const width = ai >= 24 && ai <= 27 ? 2 ** (ai - 24) : 0;
    if (width > bytes.length - cursor) {
      cursor = bytes.length;
      node.end = cursor - 1;
      node.headSize = cursor - start;
      fail('SHORT_HEADER', `Expected ${width} argument bytes.`, start, node.end);
      return node;
    }
    let argument = BigInt(ai);
    if (width) {
      argument = 0n;
      for (let i = 0; i < width; i++) argument = argument * 256n + BigInt(bytes[cursor++]);
      node.headSize += width;
      node.fields!.push({ key: 'Argument bits', value: '0x' + argument.toString(16).padStart(width * 2, '0'),
        offset: start + 1, length: width });
      const minimum = width === 1 ? 24n : 1n << BigInt(width * 4);
      if (major !== 7 && argument < minimum) {
        diagnostics.push({ severity: 'warning', code: 'NON_PREFERRED_WIDTH',
          message: 'A shorter argument would encode the same value.', start, end: cursor - 1 });
      }
    }

    if (major <= 1) {
      node.summary = String(major === 0 ? argument : -1n - argument);
    } else if (major === 7) {
      if (ai >= 25) {
        let value = halfFloat(Number(argument));
        if (ai === 26) value = view.getFloat32(start + 1);
        if (ai === 27) value = view.getFloat64(start + 1);
        node.summary = Object.is(value, -0) ? '-0' : String(value);
      } else {
        node.summary = ['false', 'true', 'null', 'undefined'][Number(argument) - 20] ?? `simple(${argument})`;
        if (ai === 24 && argument < 32n) fail('INVALID_SIMPLE', 'Extended simple values must be at least 32.', start, cursor - 1);
      }
    } else if (major <= 3 && !indefinite) {
      const payload = cursor;
      if (argument > BigInt(bytes.length - cursor)) {
        cursor = bytes.length;
        fail('SHORT_STRING', `String declares ${argument} bytes, only ${cursor - payload} remain.`, start, cursor - 1);
      } else {
        cursor += Number(argument);
        if (major === 3) {
          try {
            node.summary = textPreview(bytes.subarray(payload, cursor));
          } catch {
            node.summary = 'Invalid UTF-8';
            fail('INVALID_UTF8', 'Text string contains invalid UTF-8.', payload, cursor - 1);
          }
        } else {
          const hex = Array.from(bytes.subarray(payload, Math.min(cursor, payload + 16)),
            b => b.toString(16).padStart(2, '0')).join('');
          node.summary = `h'${hex}${argument > 16n ? '…' : ''}'`;
        }
      }
    } else {
      const expected = major === 6 ? 1n : major === 5 ? argument * 2n : argument;
      const unit = major === 5 ? 'pairs' : major <= 3 ? 'chunks' : 'items';
      node.summary = indefinite ? `Indefinite ${unit}` : `${argument} ${unit}`;
      if (major === 6) node.summary = `Tag ${argument} · ${tagNames[String(argument)] ?? 'Unknown tag'}`;
      while (!stopped && (indefinite || BigInt(node.children.length) < expected)) {
        const index = node.children.length;
        if (cursor === bytes.length) {
          fail('INCOMPLETE_CONTAINER', indefinite ? 'Missing break byte.' : 'Missing child item.', start, cursor - 1);
          break;
        }
        if (indefinite && bytes[cursor] === 255) {
          if (major === 5 && index % 2) fail('MISSING_VALUE', 'Map ended after a key.', cursor);
          cursor++;
          break;
        }
        if (major <= 3 && ((bytes[cursor] >> 5) !== major || (bytes[cursor] & 31) === 31)) {
          fail('INVALID_CHUNK', 'Expected a definite-length chunk of the same string type.', cursor);
          break;
        }
        if (depth >= MAX_DEPTH || count >= MAX_ITEMS) {
          fail('INSPECTION_LIMIT', `Inspection limit reached (${MAX_DEPTH} levels or ${MAX_ITEMS} items).`, cursor);
          break;
        }
        let childRole = `[${index}]`;
        if (major === 5) childRole = `${index % 2 ? 'Value' : 'Key'} ${Math.floor(index / 2) + 1}`;
        if (major === 6) childRole = 'Tagged value';
        if (major <= 3) childRole = `Chunk ${index + 1}`;
        node.children.push(readItem(childRole, depth + 1));
      }
      if (major === 6 && !stopped) {
        const tag = String(argument);
        const child = node.children[0];
        const labels = coseFields[tag];
        if (labels) {
          if (child.major !== 4 || child.children.length !== labels.length) {
            diagnostics.push({
              severity: 'warning', code: 'COSE_SHAPE',
              message: `${tagNames[tag]} expects an array of ${labels.length} fields.`,
              start: child.start, end: child.end,
            });
          } else {
            child.children.forEach((field, index) => {
              field.name = `${labels[index]} · ${majorNames[field.major]}`;
            });
          }
        }
        const interpretation = describeTag(node, tag, bytes);
        if (interpretation) node.summary += ` · ${interpretation}`;
      }
    }
    node.end = cursor - 1;
    node.fields!.push({ key: 'Value', value: node.summary });
    return node;
  }

  const regions: ByteRegion[] = [];
  if (bytes.length) {
    regions.push(readItem('Root', 0));
    if (cursor < bytes.length) {
      if (!stopped) fail('TRAILING_BYTES', 'Extra bytes follow the top-level item.', cursor, bytes.length - 1);
      regions.push({ id: 'cbor-remainder', name: 'Unparsed bytes', start: cursor, end: bytes.length - 1,
        colorIndex: 8, category: 'trailer', summary: `${bytes.length - cursor} bytes` });
    }
  } else {
    diagnostics.push({ severity: 'error', code: 'EMPTY', message: 'Expected a CBOR data item.' });
  }
  return {
    formatId: 'cbor', formatName: 'CBOR (RFC 8949)', regions, diagnostics,
    summary: regions.length ? `${regions[0].summary} · ${count} decoded items` : 'Empty CBOR input',
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  };
}

const foreignHeaders = [
  [0x89, 0x50, 0x4e, 0x47], [0x53, 0x51, 0x4c, 0x69, 0x74, 0x65],
  [0, 0x61, 0x73, 0x6d], [0x25, 0x50, 0x44, 0x46, 0x2d], [0x7f, 0x45, 0x4c, 0x46],
  [0x50, 0x4b, 3, 4], [0x50, 0x4b, 5, 6], [0x50, 0x4b, 7, 8],
];

export function detectCbor(bytes: Uint8Array, fileName?: string): boolean {
  if (!bytes.length) return false;
  if (!fileName?.toLowerCase().endsWith('.cbor')) {
    if (foreignHeaders.some(header => header.every((b, i) => bytes[i] === b))) return false;
    // An isolated scalar or empty collection gives little evidence of the format.
    const major = bytes[0] >> 5;
    if (major < 4 || major > 6 || bytes.length < 2) return false;
  }
  return parseCbor(bytes).diagnostics.every(d => d.severity !== 'error');
}
