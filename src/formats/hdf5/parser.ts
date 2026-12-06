import type { ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export const HDF5_SIGNATURE = [0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a] as const;

function signatureOffset(bytes: Uint8Array): number {
  for (let offset = 0; offset + 8 <= bytes.length; offset = offset === 0 ? 512 : offset * 2) {
    if (HDF5_SIGNATURE.every((value, i) => bytes[offset + i] === value)) return offset;
  }
  return -1;
}

export function detectHdf5(bytes: Uint8Array, _fileName?: string): boolean {
  return signatureOffset(bytes) >= 0;
}

function rotate(value: number, bits: number): number {
  return (value << bits) | (value >>> (32 - bits));
}

// Bob Jenkins' lookup3 / hashlittle, with HDF5's seed of zero.
export function metadataChecksum(bytes: Uint8Array, start = 0, end = bytes.length): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let a = (0xdeadbeef + end - start) >>> 0;
  let b = a;
  let c = a;
  let pos = start;
  while (end - pos > 12) {
    a += view.getUint32(pos, true);
    b += view.getUint32(pos + 4, true);
    c += view.getUint32(pos + 8, true);
    a = (a - c) ^ rotate(c, 4);
    c += b;
    b = (b - a) ^ rotate(a, 6);
    a += c;
    c = (c - b) ^ rotate(b, 8);
    b += a;
    a = (a - c) ^ rotate(c, 16);
    c += b;
    b = (b - a) ^ rotate(a, 19);
    a += c;
    c = (c - b) ^ rotate(b, 4);
    b += a;
    pos += 12;
  }
  if (pos === end) return c >>> 0;
  for (let i = 0; pos + i < end; i++) {
    const part = bytes[pos + i] << (8 * (i % 4));
    if (i < 4) a += part;
    else if (i < 8) b += part;
    else c += part;
  }
  c = (c ^ b) - rotate(b, 14);
  a = (a ^ c) - rotate(c, 11);
  b = (b ^ a) - rotate(a, 25);
  c = (c ^ b) - rotate(b, 16);
  a = (a ^ c) - rotate(c, 4);
  b = (b ^ a) - rotate(a, 14);
  c = (c ^ b) - rotate(b, 24);
  return c >>> 0;
}

interface Pointer {
  regionId: string;
  label: string;
  offset: number;
  width: number;
  value: string;
  target: number | null;
}

export interface Hdf5Data {
  version?: number;
  pointers: Pointer[];
  checks: { regionId: string; offset: number; stored: number; computed: number }[];
}

type Report = (code: string, message: string, start: number, end: number) => void;

class Cursor {
  failed = false;

  constructor(
    readonly bytes: Uint8Array,
    readonly region: ByteRegion,
    public pos: number,
    readonly limit: number,
    readonly report: Report,
  ) {}

  take(size: number): boolean {
    if (this.failed) return false;
    if (size > this.limit - this.pos) {
      this.failed = true;
      this.region.end = Math.max(this.region.end, this.limit - 1);
      this.report('TRUNCATED_STRUCTURE', `${this.region.name} needs ${size} more bytes at ${hexOffset(this.pos)}.`,
        Math.min(this.pos, this.limit - 1), this.limit - 1);
      return false;
    }
    this.pos += size;
    this.region.end = Math.max(this.region.end, this.pos - 1);
    return true;
  }

  field(key: string, value: string, offset: number, length: number) {
    this.region.fields!.push({ key, value, offset, length });
  }

  uint(size: number, key?: string): bigint {
    const start = this.pos;
    if (!this.take(size)) return 0n;
    let result = 0n;
    for (let i = this.pos - 1; i >= start; i--) {
      result = (result << 8n) | BigInt(this.bytes[i]);
    }
    if (key) this.field(key, result.toString(), start, size);
    return result;
  }

  number(size: number, key?: string): number {
    return Number(this.uint(size, key));
  }

  magic(expected: string): boolean {
    const start = this.pos;
    if (!this.take(expected.length)) return false;
    const found = String.fromCharCode(...this.bytes.subarray(start, this.pos));
    if (found !== expected) {
      this.report('INVALID_TARGET', `Expected ${expected} at ${hexOffset(start)}.`, start, this.pos - 1);
      return false;
    }
    this.field('Signature', expected, start, expected.length);
    return true;
  }
}

const MESSAGE_NAMES: Record<number, string> = {
  0: 'Nil', 1: 'Dataspace', 2: 'Link info', 3: 'Datatype', 5: 'Fill value',
  6: 'Link', 8: 'Data layout', 10: 'Group info', 11: 'Filter pipeline', 12: 'Attribute',
  16: 'Continuation', 17: 'Symbol table', 21: 'Attribute info', 22: 'Reference count',
};

class Inspector {
  readonly regions: ByteRegion[] = [];
  readonly diagnostics: FormatDiagnostic[] = [];
  readonly data: Hdf5Data = { pointers: [], checks: [] };
  private offsetWidth = 0;
  private lengthWidth = 0;
  private limit: number;
  private superEnd = 0;
  private readonly visited = new Map<number, string>();
  private readonly pending: (() => void)[] = [];
  private messagesLeft = 1024;
  private limitReported = false;

  constructor(readonly bytes: Uint8Array, readonly base: number) {
    this.limit = bytes.length;
  }

  private report: Report = (code, message, start, end) => {
    const range = this.bytes.length ? { start, end } : {};
    this.diagnostics.push({ code, message, severity: 'error', ...range });
  };

  private block(id: string, name: string, pos: number, color: ColorIndex, category: ByteRegion['category'],
    summary: string): Cursor {
    const region: ByteRegion = { id, name, start: pos, end: pos, colorIndex: color, category, summary, fields: [] };
    this.regions.push(region);
    return new Cursor(this.bytes, region, pos, this.limit, this.report);
  }

  private checksum(c: Cursor, start: number) {
    const offset = c.pos;
    const stored = c.number(4);
    if (c.failed) return;
    const computed = metadataChecksum(this.bytes, start, offset);
    this.data.checks.push({ regionId: c.region.id, offset, stored, computed });
    c.field('Metadata checksum', hexOffset(stored, 8), offset, 4);
    if (stored !== computed) {
      this.report('CHECKSUM_MISMATCH', `${c.region.name} stores ${hexOffset(stored, 8)}, computed ${hexOffset(computed, 8)}.`,
        offset, offset + 3);
    }
  }

  private pointer(c: Cursor, label: string, required = false): number | null {
    const offset = c.pos;
    const width = this.offsetWidth;
    const raw = c.uint(width);
    if (c.failed) return null;
    const undefinedAddress = raw === (1n << BigInt(width * 8)) - 1n;
    const value = undefinedAddress ? 'Undefined' : '0x' + raw.toString(16).toUpperCase();
    const physical = raw + BigInt(this.base);
    let target: number | null = null;
    if (undefinedAddress) {
      if (required) this.report('MISSING_POINTER', `${label} is undefined.`, offset, offset + width - 1);
    } else if (physical < BigInt(this.superEnd) || physical >= BigInt(this.limit)) {
      this.report('INVALID_POINTER', `${label} (${value}) lies outside the addressable data.`, offset, offset + width - 1);
    } else {
      target = Number(physical);
    }
    c.field(label, value, offset, width);
    this.data.pointers.push({ regionId: c.region.id, label, offset, width, value, target });
    return target;
  }

  private inspectionLimit(offset: number) {
    if (this.limitReported) return;
    this.limitReported = true;
    this.diagnostics.push({ code: 'INSPECTION_LIMIT', severity: 'info',
      message: 'Stopped after the metadata inspection limit.', start: offset, end: offset });
  }

  private follow(target: number | null, kind: string, inspect: (pos: number) => void) {
    if (target === null) return;
    const previous = this.visited.get(target);
    if (previous !== undefined) {
      if (previous !== kind) {
        this.report('CONFLICTING_TARGET', `Both ${previous} and ${kind} reference the same block.`, target, target);
      }
      return;
    }
    if (this.visited.size >= 128) {
      this.inspectionLimit(target);
      return;
    }
    this.visited.set(target, kind);
    this.pending.push(() => inspect(target));
  }

  run(): ParsedFile {
    if (this.base < 0) {
      this.report('INVALID_SIGNATURE', 'Expected the eight-byte HDF5 signature at a superblock boundary.',
        0, Math.min(7, this.bytes.length - 1));
    } else {
      if (this.base) {
        this.block('user-block', 'User block', 0, 8, 'metadata', 'Application data preceding the superblock.').take(this.base);
      }
      const sig = this.block('signature', 'HDF5 signature', this.base, 1, 'header', 'Eight bytes marking the start of the HDF5 address space.');
      sig.take(8);
      sig.field('File signature', '89 48 44 46 0D 0A 1A 0A', this.base, 8);
      if (sig.pos < this.limit) this.superblock(sig.pos);
      else this.report('TRUNCATED_STRUCTURE', 'Missing superblock version.', sig.pos - 1, sig.pos - 1);
      for (const visit of this.pending) visit();
    }
    this.regions.sort((a, b) => a.start - b.start);
    return {
      formatId: 'hdf5', formatName: 'HDF5 Scientific Data',
      summary: this.data.version === undefined ? 'Incomplete HDF5 header.' :
        `Superblock v${this.data.version} · ${this.data.pointers.length} address fields · ${this.data.checks.length} metadata checksums.`,
      regions: this.regions, diagnostics: this.diagnostics, data: this.data,
      bloat: this.regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
    };
  }

  private superblock(start: number) {
    const c = this.block('superblock', 'Superblock', start, 2, 'header', 'File geometry and root group entry point.');
    const version = c.number(1, 'Superblock version');
    this.data.version = version;
    if (version > 3) {
      this.report('UNSUPPORTED_VERSION', `Unknown superblock version ${version}.`, start, start);
      return;
    }
    const legacy = version < 2;
    if (legacy) {
      c.number(1, 'Free-space version');
      c.number(1, 'Symbol table entry version');
      c.take(1);
      c.number(1, 'Shared message version');
    }
    const widths = c.pos;
    this.offsetWidth = c.number(1, 'Offset width');
    this.lengthWidth = c.number(1, 'Length width');
    if (c.failed) return;
    const supported = [2, 4, 8, 16, 32];
    for (const [i, width] of [this.offsetWidth, this.lengthWidth].entries()) {
      if (!supported.includes(width)) {
        this.report('INVALID_WIDTH', `Invalid integer width of ${width} bytes.`, widths + i, widths + i);
        return;
      }
    }
    if (legacy) {
      c.take(1);
      c.number(2, 'Group leaf K');
      c.number(2, 'Group internal K');
    }
    c.number(legacy ? 4 : 1, 'File consistency flags');
    if (version === 1) {
      c.number(2, 'Indexed storage internal K');
      c.take(2);
    }
    const width = this.offsetWidth;
    this.superEnd = c.pos + (legacy ? 5 * width + this.lengthWidth + 24 : 4 * width + 4);
    const storedBase = c.uint(width, 'Base address');
    const optionalOffset = c.pos;
    c.take(width);
    const eofOffset = c.pos;
    const eof = c.uint(width, 'End of file address');
    if (c.failed) return;
    // EOF is absolute on disk. Relative pointers travel with the signature if a user block moves.
    const physicalEnd = eof - storedBase + BigInt(this.base);
    if (physicalEnd < BigInt(this.superEnd) || physicalEnd > BigInt(this.limit)) {
      this.report('INVALID_EOF', `Declared end of file resolves to ${physicalEnd} (file size ${this.limit}).`,
        eofOffset, eofOffset + width - 1);
    } else if (physicalEnd < BigInt(this.limit)) {
      const tail = this.block('trailer', 'Trailing bytes', Number(physicalEnd), 8, 'trailer', 'Bytes beyond the HDF5 end-of-file address.');
      tail.take(this.limit - tail.pos);
      this.diagnostics.push({ severity: 'warning', code: 'TRAILING_BYTES', message: tail.region.summary,
        start: tail.region.start, end: tail.region.end });
      this.limit = Number(physicalEnd);
    }
    const optional = new Cursor(this.bytes, c.region, optionalOffset, c.pos, this.report);
    this.pointer(optional, legacy ? 'Free-space address' : 'Superblock extension');
    if (legacy) {
      this.pointer(c, 'Driver information');
      c.uint(this.lengthWidth, 'Root link name offset');
    }
    this.follow(this.pointer(c, 'Root group object header', true), 'object header', pos => this.objectHeader(pos));
    if (legacy) {
      const cache = c.number(4, 'Root symbol cache type');
      c.take(4);
      if (cache === 1 && 2 * width <= 16) {
        this.groupIndexes(c);
        c.take(16 - 2 * width);
      } else {
        c.take(16);
      }
    } else {
      this.checksum(c, this.base);
    }
  }

  private groupIndexes(c: Cursor) {
    this.follow(this.pointer(c, 'Group B-tree', true), 'TREE', pos => this.legacyIndex(pos, true));
    this.follow(this.pointer(c, 'Local name heap', true), 'HEAP', pos => this.legacyIndex(pos, false));
  }

  private legacyIndex(pos: number, tree: boolean) {
    const c = this.block('index-' + pos, tree ? 'Group B-tree' : 'Local name heap', pos, tree ? 5 : 4, 'index',
      tree ? 'Legacy group index node prefix.' : 'Local heap header for group member names.');
    if (!c.magic(tree ? 'TREE' : 'HEAP')) return;
    if (tree) {
      c.number(1, 'Node type');
      c.number(1, 'Node level');
      c.number(2, 'Entries used');
      this.pointer(c, 'Left sibling');
      this.pointer(c, 'Right sibling');
    } else {
      c.number(1, 'Version');
      c.take(3);
      c.uint(this.lengthWidth, 'Data segment size');
      c.uint(this.lengthWidth, 'Free list head');
      this.pointer(c, 'Heap data segment');
    }
  }

  private objectHeader(pos: number, linkName?: string) {
    const root = linkName === undefined;
    const c = this.block(root ? 'root' : 'object-' + pos, linkName ?? 'Root group', pos, root ? 3 : 6,
      'metadata', root ? 'Object header for the root group (/).' : 'Object header reached by a hard link from the root.');
    const modern = this.bytes[pos] !== 1;
    if (modern && !c.magic('OHDR')) return;
    const version = c.number(1, 'Object header version');
    if (c.failed) return;
    if (version !== (modern ? 2 : 1)) {
      this.report('UNSUPPORTED_VERSION', `Unknown object header version ${version}.`, c.pos - 1, c.pos - 1);
      return;
    }
    let flags = 0;
    let size: bigint;
    if (modern) {
      flags = c.number(1, 'Object header flags');
      if (flags & 32) c.take(16);
      if (flags & 16) c.take(4);
      size = c.uint(2 ** (flags & 3), 'Chunk size');
    } else {
      c.take(1);
      c.number(2, 'Header message count');
      c.number(4, 'Reference count');
      size = c.uint(4, 'Chunk size');
      c.take(4);
    }
    if (c.failed) return;
    this.chunk(c, size, modern, flags, root);
  }

  private chunk(c: Cursor, size: bigint, modern: boolean, flags: number, root: boolean) {
    const start = c.pos;
    if (!c.take(Number(size))) return;
    const messages = new Cursor(this.bytes, c.region, start, c.pos, this.report);
    const headerSize = modern ? (flags & 4 ? 6 : 4) : 8;
    while (messages.limit - messages.pos >= headerSize) {
      if (this.messagesLeft-- <= 0) {
        this.inspectionLimit(messages.pos);
        break;
      }
      const header = messages.pos;
      const type = messages.number(modern ? 1 : 2);
      const length = messages.number(2);
      const messageFlags = messages.number(1);
      messages.take(headerSize - (modern ? 4 : 5));
      const body = messages.pos;
      if (!messages.take(length)) break;
      messages.field('Message', MESSAGE_NAMES[type] ?? `Type ${type}`, header, headerSize);
      if (messageFlags & 2) continue; // The body is a shared-message reference.
      const m = new Cursor(this.bytes, c.region, body, messages.pos, this.report);
      if (type === 2 || type === 21) this.denseIndexes(m, type === 21);
      if (type === 17) this.groupIndexes(m);
      if (type === 6 && root) this.link(m);
      if (type === 16) {
        const target = this.pointer(m, 'Object header continuation', true);
        const length = m.uint(this.lengthWidth, 'Continuation size');
        if (!m.failed) this.follow(target, 'continuation', pos => {
          const next = this.block('chunk-' + pos, 'Header continuation', pos, 3, 'metadata', 'Additional object header messages.');
          if (modern && !next.magic('OCHK')) return;
          if (modern && length < 8n) {
            this.report('INVALID_CHUNK_SIZE', 'Continuation length cannot hold its prefix and checksum.', m.pos - this.lengthWidth, m.pos - 1);
            return;
          }
          this.chunk(next, modern ? length - 8n : length, modern, flags, root);
        });
      }
    }
    if (modern) this.checksum(c, c.region.start);
  }

  private link(c: Cursor) {
    if (c.number(1) !== 1) return;
    const flags = c.number(1);
    const type = flags & 8 ? c.number(1) : 0;
    if (flags & 4) c.take(8);
    if (flags & 16) c.take(1);
    const length = Number(c.uint(2 ** (flags & 3)));
    const start = c.pos;
    if (!c.take(length) || !length) return;
    const name = new TextDecoder().decode(this.bytes.subarray(start, start + Math.min(80, length))) + (length > 80 ? '…' : '');
    c.field('Link name', name, start, length);
    if (type === 0) {
      const path = '/' + name;
      this.follow(this.pointer(c, path, true), 'object header', pos => this.objectHeader(pos, path));
    }
  }

  private denseIndexes(c: Cursor, attributes: boolean) {
    const version = c.number(1);
    if (c.failed) return;
    if (version !== 0) {
      this.report('UNSUPPORTED_VERSION', 'Unknown dense index message version.', c.pos - 1, c.pos - 1);
      return;
    }
    const flags = c.number(1);
    if (flags & 1) c.uint(attributes ? 2 : 8, 'Maximum creation index');
    this.follow(this.pointer(c, 'Fractal heap'), 'FRHP', pos => this.fractalHeap(pos));
    this.follow(this.pointer(c, 'Name index B-tree'), 'BTHD', pos => this.btree(pos));
    if (flags & 2) this.follow(this.pointer(c, 'Creation order B-tree'), 'BTHD', pos => this.btree(pos));
  }

  private indexHeader(c: Cursor, magic: string): boolean {
    if (!c.magic(magic)) return false;
    const version = c.number(1, 'Version');
    if (version !== 0) this.report('UNSUPPORTED_VERSION', `Unknown ${magic} version ${version}.`, c.pos - 1, c.pos - 1);
    return version === 0 && !c.failed;
  }

  private fractalHeap(pos: number) {
    const c = this.block('heap-' + pos, 'Fractal heap', pos, 4, 'index', 'Dense metadata storage and doubling-table geometry.');
    if (!this.indexHeader(c, 'FRHP')) return;
    c.number(2, 'Heap ID length');
    const filterLength = c.number(2, 'Filter pipeline length');
    c.number(1, 'Heap flags');
    c.number(4, 'Maximum managed object size');
    const size = this.lengthWidth;
    c.uint(size, 'Next huge object ID');
    this.follow(this.pointer(c, 'Huge object B-tree'), 'BTHD', ptr => this.btree(ptr));
    c.uint(size, 'Free managed space');
    this.pointer(c, 'Free-space manager');
    for (const key of ['Managed space', 'Allocated managed space', 'Allocation iterator', 'Managed object count',
      'Huge object bytes', 'Huge object count', 'Tiny object bytes', 'Tiny object count']) c.uint(size, key);
    c.number(2, 'Table width');
    c.uint(size, 'Starting block size');
    c.uint(size, 'Maximum direct block size');
    c.number(2, 'Maximum heap address bits');
    c.number(2, 'Starting root rows');
    const target = this.pointer(c, 'Heap root block');
    const rows = c.number(2, 'Current root rows');
    if (filterLength) {
      c.uint(size, 'Filtered root block size');
      c.number(4, 'Filter mask');
      c.take(filterLength);
    }
    this.checksum(c, pos);
    const magic = rows ? 'FHIB' : 'FHDB';
    if (!c.failed) this.follow(target, magic, ptr => this.nodePrefix(ptr, magic));
  }

  private btree(pos: number) {
    const c = this.block('btree-' + pos, 'B-tree v2 header', pos, 5, 'index', 'Index geometry, record counts and root node location.');
    if (!this.indexHeader(c, 'BTHD')) return;
    c.number(1, 'Tree type');
    c.number(4, 'Node size');
    c.number(2, 'Record size');
    const depth = c.number(2, 'Depth');
    c.number(1, 'Split threshold (%)');
    c.number(1, 'Merge threshold (%)');
    const target = this.pointer(c, 'B-tree root node');
    c.number(2, 'Root record count');
    c.uint(this.lengthWidth, 'Total records');
    this.checksum(c, pos);
    const magic = depth ? 'BTIN' : 'BTLF';
    if (!c.failed) this.follow(target, magic, ptr => this.nodePrefix(ptr, magic));
  }

  private nodePrefix(pos: number, magic: string) {
    const names: Record<string, string> = {
      FHIB: 'Indirect heap block', FHDB: 'Direct heap block', BTLF: 'B-tree leaf', BTIN: 'B-tree internal node',
    };
    const heap = magic.startsWith('FH');
    const c = this.block('node-' + pos, names[magic], pos, heap ? 4 : 5, 'index', 'Prefix of the referenced root block.');
    if (!this.indexHeader(c, magic)) return;
    if (heap) this.pointer(c, 'Owning heap header', true);
    else c.number(1, 'Tree type');
  }
}

export function parseHdf5(bytes: Uint8Array): ParsedFile {
  return new Inspector(bytes, signatureOffset(bytes)).run();
}
