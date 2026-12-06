import type {
  BloatSlice, ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile,
} from '../../core/types';

export const stages = ['Staged', 'Base', 'Ours', 'Theirs'] as const;

interface CacheEntry {
  region: ByteRegion;
  path: string;
  stage: number;
  mode: string;
  size: number;
}

interface CacheTreeNode {
  region: ByteRegion;
  depth: number;
  entries: number;
}

interface Extension {
  region: ByteRegion;
  nodes: CacheTreeNode[];
}

export interface GitIndexData {
  version?: number;
  declaredCount?: number;
  entries: CacheEntry[];
  extensions: Extension[];
  checksum?: 'Verified' | 'Mismatch' | 'Skipped';
}

type Issue = (code: string, message: string, start: number, end: number, severity?: FormatDiagnostic['severity']) => void;

const decoder = new TextDecoder('utf-8', { ignoreBOM: true });
const recordLimit = 50_000;

export function detect(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[0] === 0x44 && bytes[1] === 0x49 && bytes[2] === 0x52 && bytes[3] === 0x43;
}

function field(key: string, value: string | number, offset: number, length: number): DecodedField {
  return { key, value: String(value), offset, length };
}

function region(id: string, name: string, start: number, end: number, colorIndex: ColorIndex,
  category: ByteRegion['category'], summary: string, fields: DecodedField[] = []): ByteRegion {
  return { id, name, start, end, colorIndex, category, summary, fields };
}

function hex(bytes: Uint8Array) {
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
}

function displayPath(bytes: Uint8Array) {
  // Keep display strings bounded even when thousands of v4 entries share a long prefix.
  return decoder.decode(bytes.subarray(0, 512)) + (bytes.length > 512 ? '…' : '');
}

function rotate(word: number, n: number) {
  return (word << n) | (word >>> (32 - n));
}

// SHA-1 uses an 80-word schedule. Synthesize padding in the last block(s)
// so the synchronous plugin can hash a file view without duplicating it.
function sha1(bytes: Uint8Array) {
  const words = new Uint32Array(80);
  const state = Uint32Array.of(0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0);
  const constants = [0x5a827999, 0x6ed9eba1, 0x8f1bbcdc, 0xca62c1d6];
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const padded = Math.ceil((bytes.length + 9) / 64) * 64;
  for (let pos = 0; pos < padded; pos += 64) {
    for (let j = 0; j < 16; j++) {
      const at = pos + j * 4;
      if (at + 4 <= bytes.length) {
        words[j] = view.getUint32(at);
      } else {
        let word = 0;
        for (let k = at; k < at + 4; k++) {
          let byte = bytes[k] ?? 0;
          if (k === bytes.length) byte = 0x80;
          if (k >= padded - 8) byte = Math.floor(bytes.length * 8 / 256 ** (padded - 1 - k)) & 255;
          word = (word << 8) | byte;
        }
        words[j] = word;
      }
    }
    let [a, b, c, d, e] = state;
    for (let j = 0; j < 80; j++) {
      if (j >= 16) words[j] = rotate(words[j - 3] ^ words[j - 8] ^ words[j - 14] ^ words[j - 16], 1);
      let f = b ^ c ^ d;
      if (j < 20) f = (b & c) | (~b & d);
      else if (j >= 40 && j < 60) f = (b & c) | (b & d) | (c & d);
      const next = (rotate(a, 5) + f + e + constants[Math.floor(j / 20)] + words[j]) | 0;
      e = d;
      d = c;
      c = rotate(b, 30);
      b = a;
      a = next;
    }
    [a, b, c, d, e].forEach((value, i) => { state[i] += value; });
  }
  return Array.from(state, value => value.toString(16).padStart(8, '0')).join('');
}

function compareBytes(a: Uint8Array, b: Uint8Array) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

function readEntries(body: Uint8Array, view: DataView, version: number, count: number,
  entries: CacheEntry[], regions: ByteRegion[], issue: Issue) {
  let pos = 12;
  let previous: Uint8Array = new Uint8Array();
  let pathBuffer = new Uint8Array(0);
  for (let index = 0; index < count; index++) {
    const start = pos;
    function fail(code: string, message: string, at = start) {
      issue(code, message, at, Math.max(at, body.length - 1));
      if (start < body.length) {
        regions.push(region('entry-remainder', 'Undecoded entries', start, body.length - 1, 8, 'payload', message));
      }
      return body.length;
    }
    if (index >= recordLimit) return fail('ENTRY_LIMIT', 'Entry display limit reached.');
    if (start + 62 > body.length) return fail('SHORT_ENTRY', `Entry ${index + 1} needs a 62-byte fixed prefix.`);

    const flags = view.getUint16(start + 60);
    const stage = (flags >>> 12) & 3;
    const extended = Boolean(flags & 0x4000);
    const size = view.getUint32(start + 36);
    const mode = view.getUint32(start + 24).toString(8).padStart(6, '0');
    const fields: DecodedField[] = [];
    for (const [i, key] of ['ctime seconds', 'ctime nanoseconds', 'mtime seconds', 'mtime nanoseconds',
      'Device', 'Inode', 'Mode', 'UID', 'GID', 'File size'].entries()) {
      const offset = start + i * 4;
      fields.push(field(key, key === 'Mode' ? mode : view.getUint32(offset), offset, 4));
    }
    fields.push(
      field('Object SHA-1', hex(body.subarray(start + 40, start + 60)), start + 40, 20),
      field('Flags', '0x' + flags.toString(16).padStart(4, '0'), start + 60, 2),
      field('Stage', `${stage} · ${stages[stage]}`, start + 60, 2),
      field('Assume valid', flags & 0x8000 ? 'Yes' : 'No', start + 60, 2),
      field('Name length', flags & 0xfff, start + 60, 2),
    );
    pos = start + 62;
    if (extended && version === 2) {
      issue('V2_EXTENDED', 'Version 2 reserves the extended flag.', pos - 2, pos - 1);
    } else if (extended) {
      if (pos + 2 > body.length) return fail('SHORT_FLAGS', 'Incomplete extended flags.', pos);
      const bits = view.getUint16(pos);
      fields.push(
        field('Skip worktree', bits & 0x4000 ? 'Yes' : 'No', pos, 2),
        field('Intent to add', bits & 0x2000 ? 'Yes' : 'No', pos, 2),
      );
      if (bits & 0x9fff) issue('RESERVED_FLAGS', 'Reserved extended flag bits are set.', pos, pos + 1);
      pos += 2;
    }

    let keep = 0;
    if (version === 4) {
      const stripStart = pos;
      let strip = 0;
      while (true) {
        if (pos >= body.length) return fail('SHORT_STRIP', 'Incomplete v4 strip count.', stripStart);
        const byte = body[pos++];
        strip = strip * 128 + (byte & 127);
        if (strip > previous.length) return fail('BAD_STRIP', 'Strip count exceeds the previous pathname length.', stripStart);
        if (byte < 128) break;
        strip++;
      }
      keep = previous.length - strip;
      fields.push(field('Strip from previous', strip, stripStart, pos - stripStart));
    }
    const pathStart = pos;
    const nul = body.indexOf(0, pathStart);
    if (nul < 0) return fail('SHORT_PATH', 'Pathname has no NUL terminator.', pathStart);

    const suffix = body.subarray(pathStart, nul);
    const order = compareBytes(previous.subarray(keep), suffix);
    let pathBytes = suffix;
    if (version === 4 && keep + suffix.length > 0) {
      const length = keep + suffix.length;
      if (pathBuffer.length < length) {
        const larger = new Uint8Array(Math.max(length, pathBuffer.length * 2));
        larger.set(previous.subarray(0, keep));
        pathBuffer = larger;
      }
      pathBuffer.set(suffix, keep);
      pathBytes = pathBuffer.subarray(0, length);
    }
    if (index && pathBytes.length && (order > 0 || (order === 0 && stage <= entries[index - 1].stage))) {
      issue('ENTRY_ORDER', 'Pathnames must be sorted by unsigned bytes, then by increasing stage.', pathStart, nul);
    }
    if ((flags & 0xfff) !== Math.min(pathBytes.length, 0xfff)) {
      issue('NAME_LENGTH', 'Flag length differs from the reconstructed pathname length.', start + 60, start + 61);
    }
    const path = displayPath(pathBytes);
    fields.push(field(version === 4 ? 'Stored suffix' : 'Pathname', displayPath(suffix), pathStart, suffix.length + 1));
    pos = nul + 1;
    if (version !== 4) {
      const end = start + 8 * Math.ceil((pos - start) / 8);
      if (end > body.length) return fail('SHORT_PADDING', 'Incomplete entry alignment padding.', nul);
      if (end > pos) fields.push(field('Padding', `${end - pos} bytes`, pos, end - pos));
      for (let i = pos; i < end; i++) {
        if (body[i] !== 0) {
          issue('BAD_PADDING', 'Entry alignment padding contains a nonzero byte.', i, i);
          break;
        }
      }
      pos = end;
    }
    const entryRegion = region(`entry-${index}`, path || '(empty path)', start, pos - 1, stage ? 6 : 3, 'index',
      `${stages[stage]} · mode ${mode} · ${size} bytes`, fields);
    regions.push(entryRegion);
    entries.push({ region: entryRegion, path, stage, mode, size });
    previous = pathBytes;
  }
  return pos;
}

function readCacheTree(bytes: Uint8Array, start: number, end: number, extension: Extension, issue: Issue) {
  const payload = bytes.subarray(0, end); // Explicit boundary for delimiter searches.
  const parents: number[] = [];
  const { nodes } = extension;
  let pos = start;
  while (pos < end) {
    if (nodes.length >= recordLimit) {
      issue('TREE_LIMIT', 'Cache-tree display limit reached.', pos, end - 1, 'warning');
      return;
    }
    if (nodes.length && !parents.length) {
      issue('TREE_CHILDREN', 'Extra node after the root subtree was complete.', pos, end - 1);
      return;
    }
    const nul = payload.indexOf(0, pos);
    const counts = nul < 0 ? null : payload.subarray(nul + 1, Math.min(end, nul + 25));
    const newline = counts?.indexOf(10) ?? -1;
    const match = counts && newline >= 0 && /^(-?\d+) (\d+)$/.exec(decoder.decode(counts.subarray(0, newline)));
    if (!match || !Number.isSafeInteger(Number(match[1])) || !Number.isSafeInteger(Number(match[2]))) {
      issue('TREE_RECORD', 'Expected a NUL-terminated component and two decimal counts ending in LF.', pos, end - 1);
      return;
    }

    const entryCount = Number(match[1]);
    const children = Number(match[2]);
    const hashStart = nul + newline + 2;
    const next = hashStart + (entryCount < 0 ? 0 : 20);
    if (next > end) {
      issue('TREE_OID', 'Cached tree object ID is incomplete.', Math.min(hashStart, end - 1), end - 1);
      return;
    }
    const name = displayPath(payload.subarray(pos, nul));
    if (nodes.length === 0 ? name !== '' : name === '') {
      issue('TREE_NAME', 'Only the root cache-tree record has an empty component.', pos, nul);
    }
    const split = nul + 1 + match[1].length;
    const fields = [
      field('Directory component', name || '/', pos, nul - pos + 1),
      field('Covered entries', entryCount, nul + 1, match[1].length),
      field('Subtrees', children, split + 1, match[2].length),
    ];
    if (entryCount >= 0) fields.push(field('Tree SHA-1', hex(payload.subarray(hashStart, next)), hashStart, 20));

    const summary = entryCount < 0 ? 'Invalidated cache tree' : `${entryCount} covered entries`;
    const node = region(`${extension.region.id}-node-${nodes.length}`, name ? name + '/' : '/',
      pos, next - 1, 4, 'metadata', `${summary} · ${children} subtrees`, fields);
    nodes.push({ region: node, depth: parents.length, entries: entryCount });
    extension.region.children!.push(node);

    if (parents.length) parents[parents.length - 1]--;
    if (children) parents.push(children);
    while (parents.length && parents[parents.length - 1] === 0) parents.pop();
    pos = next;
  }
  if (!nodes.length || parents.length) {
    issue('TREE_CHILDREN', 'Cache tree is missing the root or a declared subtree.', extension.region.start, end - 1);
  }
}

function readExtensions(body: Uint8Array, view: DataView, pos: number, headerLimit: number, extensions: Extension[],
  regions: ByteRegion[], issue: Issue) {
  while (pos < headerLimit) {
    if (pos + 8 > body.length || extensions.length >= recordLimit) {
      const reason = pos + 8 > body.length ? 'Incomplete extension header.' : 'Extension display limit reached.';
      issue('EXTENSION_HEADER', reason, pos, body.length - 1);
      regions.push(region('extension-remainder', 'Undecoded extension bytes', pos, body.length - 1, 8, 'payload', reason));
      return body.length;
    }
    const signature = String.fromCharCode(body[pos], body[pos + 1], body[pos + 2], body[pos + 3]);
    const size = view.getUint32(pos + 4);
    const start = pos + 8;
    const end = Math.min(start + size, body.length);
    const extRegion = region(`ext-${extensions.length}`, signature, pos, end - 1, 4, 'metadata',
      `${signature} extension · ${size} payload bytes`, [
        field('Signature', signature, pos, 4),
        field('Payload size', size, pos + 4, 4),
      ]);
    const extension: Extension = { region: extRegion, nodes: [] };
    extensions.push(extension);
    regions.push(extRegion);
    if (end - start !== size) issue('EXTENSION_SIZE', 'Extension length exceeds the available payload.', pos + 4, pos + 7);
    if (signature === 'TREE') {
      extRegion.children = [];
      readCacheTree(body, start, end, extension, issue);
    } else if (body[pos] < 65 || body[pos] > 90) {
      issue('REQUIRED_EXTENSION', `Entry interpretation depends on the ${signature} extension.`, pos, pos + 3, 'warning');
    }
    pos = end;
  }
  return pos;
}

export function parse(bytes: Uint8Array): ParsedFile {
  const data: GitIndexData = { entries: [], extensions: [] };
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const result: ParsedFile = {
    formatId: 'gitindex', formatName: 'Git Staging Index', summary: 'Incomplete DIRC header.',
    regions, diagnostics, bloat, data,
  };

  const issue: Issue = (code, message, start, end, severity = 'error') => {
    const clamp = (offset: number) => Math.max(0, Math.min(bytes.length - 1, offset));
    const bounds = bytes.length ? { start: clamp(start), end: clamp(end) } : {};
    diagnostics.push({ code, severity, message, ...bounds });
  };
  const header = region('header', 'DIRC header', 0, Math.min(bytes.length, 12) - 1, 1, 'header',
    'Index signature, format version and declared entry count.');
  if (bytes.length) regions.push(header);
  if (bytes.length < 12) {
    issue('SHORT_HEADER', 'The DIRC header requires 12 bytes.', 0, 11);
    return result;
  }
  if (!detect(bytes)) {
    issue('BAD_MAGIC', 'Expected the DIRC signature.', 0, 3);
    result.summary = 'Invalid Git index signature.';
    return result;
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const version = view.getUint32(4);
  const count = view.getUint32(8);
  data.version = version;
  data.declaredCount = count;
  header.fields = [field('Signature', 'DIRC', 0, 4), field('Version', version, 4, 4), field('Entries', count, 8, 4)];
  result.summary = `DIRC v${version} · ${count} declared entries`;
  if (version < 2 || version > 4) issue('BAD_VERSION', `Unsupported index version ${version}.`, 4, 7);
  if (bytes.length < 32) {
    if (bytes.length > 12) regions.push(region('remainder', 'Incomplete index', 12, bytes.length - 1,
      8, 'payload', 'Too few bytes for a complete checksum.'));
    issue('SHORT_CHECKSUM', 'A SHA-1 index requires a 20-byte trailer after the header and records.', 12, bytes.length - 1);
    return result;
  }

  const trailer = bytes.length - 20;
  const body = bytes.subarray(0, trailer);
  const stored = hex(bytes.subarray(trailer));
  const skipped = /^0{40}$/.test(stored);
  const computed = sha1(body);
  let checksumStart = trailer;
  if (version >= 2 && version <= 4) {
    const pos = readEntries(body, view, version, count, data.entries, regions, issue);
    readExtensions(body, view, pos, trailer, data.extensions, regions, issue);
    // Losing the tail of the checksum shifts the presumed boundary into the
    // last record. Recover its true extent only if the framing and digest prefix agree.
    if (diagnostics.length && !skipped && computed !== stored) {
      const entries: CacheEntry[] = [];
      const extensions: Extension[] = [];
      const recovered: ByteRegion[] = [];
      let intact = true;
      const flagIssue = () => { intact = false; };
      const entryEnd = readEntries(bytes, view, version, count, entries, recovered, flagIssue);
      const end = intact ? readExtensions(bytes, view, entryEnd, trailer, extensions, recovered, flagIssue) : trailer;
      if (intact && end > trailer && sha1(bytes.subarray(0, end)).startsWith(hex(bytes.subarray(end)))) {
        data.entries = entries;
        data.extensions = extensions;
        regions.length = 1;
        for (const item of recovered) regions.push(item);
        diagnostics.length = 0;
        checksumStart = end;
      }
    }
  }
  if (checksumStart > trailer) {
    const size = bytes.length - checksumStart;
    if (size) regions.push(region('checksum', 'Partial SHA-1 trailer', checksumStart, bytes.length - 1,
      7, 'trailer', `${size} of 20 digest bytes present.`));
    issue('SHORT_CHECKSUM', `Only ${size} of 20 checksum bytes remain after the index records.`, checksumStart, bytes.length - 1);
  } else {
    data.checksum = skipped ? 'Skipped' : stored === computed ? 'Verified' : 'Mismatch';
    if (data.checksum === 'Mismatch') {
      issue('CHECKSUM_MISMATCH', 'Stored SHA-1 differs from the digest of the preceding index bytes.', trailer, bytes.length - 1);
    } else if (skipped) {
      issue('CHECKSUM_SKIPPED', 'All-zero trailer indicates skipped index hashing.', trailer, bytes.length - 1, 'info');
    }
    regions.push(region('checksum', 'SHA-1 trailer', trailer, bytes.length - 1, 7, 'trailer',
      data.checksum, [field('Stored SHA-1', stored, trailer, 20), { key: 'Computed SHA-1', value: computed }]));
  }

  const bins = new Map<string, BloatSlice>();
  for (const item of regions) {
    const label = item.category === 'index' ? 'Cache entries' : item.name;
    const bin = bins.get(label) ?? { label, bytes: 0, colorIndex: item.colorIndex, regionId: item.id };
    bin.bytes += item.end - item.start + 1;
    bins.set(label, bin);
  }
  for (const bin of bins.values()) bloat.push(bin);
  return result;
}
