import type { BloatSlice, ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';

const JSON_CHUNK = 0x4e4f534a;
const BIN_CHUNK = 0x004e4942;
const utf8 = new TextDecoder('utf-8', { fatal: true });

type JsonObject = Record<string, unknown>;
type Issue = (code: string, message: string, start: number, end: number) => void;

function object(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : {};
}

function list(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function unsigned(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

const roles = {
  header: ['Container headers', 1, 'header'],
  json: ['Scene JSON', 2, 'metadata'],
  geometry: ['Mesh geometry', 3, 'payload'],
  image: ['Embedded images', 4, 'payload'],
  other: ['Other buffer data', 5, 'payload'],
  gap: ['Outside buffer views', 6, 'payload'],
  pad: ['Alignment padding', 7, 'padding'],
  excess: ['Excess bytes', 8, 'trailer'],
  unknown: ['Unclassified bytes', 5, 'payload'],
} as const;

type Role = keyof typeof roles;
type Add = (role: Role, name: string, start: number, stop: number, summary: string) => ByteRegion;

export interface GlbData {
  bin?: { start: number; stop: number };
  scene?: { scenes: number; nodes: number; meshes: number; images: number };
}

export function detectGlb(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes[0] === 0x67 && bytes[1] === 0x6c && bytes[2] === 0x54 && bytes[3] === 0x46;
}

function meshViews(scene: JsonObject): Set<number> {
  const accessors = list(scene.accessors);
  const views = new Set<number>();
  const used = new Set<number>();
  function useAccessor(index: unknown) {
    if (!unsigned(index) || used.has(index)) return;
    used.add(index);
    const accessor = object(accessors[index]);
    const sparse = object(accessor.sparse);
    for (const item of [accessor, object(sparse.indices), object(sparse.values)]) {
      if (unsigned(item.bufferView)) views.add(item.bufferView);
    }
  }
  for (const mesh of list(scene.meshes)) {
    for (const item of list(object(mesh).primitives)) {
      const primitive = object(item);
      useAccessor(primitive.indices);
      Object.values(object(primitive.attributes)).forEach(useAccessor);
      for (const target of list(primitive.targets)) Object.values(object(target)).forEach(useAccessor);
    }
  }
  return views;
}

function inspectBin(bytes: Uint8Array, start: number, stop: number, scene: JsonObject | undefined,
                    jsonRegion: ByteRegion | undefined, add: Add, issue: Issue) {
  const buffer = object(list(scene?.buffers)[0]);
  if (!scene || buffer.uri !== undefined || !unsigned(buffer.byteLength)) {
    if (start < stop) add('unknown', 'BIN payload', start, stop, 'Binary data without a matching embedded buffer.');
    return;
  }

  const length = buffer.byteLength;
  const bufferStop = Math.min(stop, start + length);
  if (length > stop - start) {
    issue('SHORT_BUFFER', 'The embedded buffer requires more bytes than the BIN chunk contains.', start - 8, start - 5);
  }
  const geometry = meshViews(scene);
  const images = new Set(list(scene.images).map(image => object(image).bufferView));
  const spans: { begin: number; end: number; index: number; role: Role }[] = [];
  list(scene.bufferViews).forEach((value, index) => {
    const view = object(value);
    if (view.buffer !== 0) return;
    const offset = view.byteOffset === undefined ? 0 : view.byteOffset;
    const size = view.byteLength;
    if (!unsigned(offset) || !unsigned(size) || size === 0 || size > length - offset) {
      if (jsonRegion) issue('INVALID_VIEW', `bufferView[${index}] has an invalid embedded buffer range.`, jsonRegion.start, jsonRegion.end);
      return;
    }
    const role = images.has(index) ? 'image' : geometry.has(index) ? 'geometry' : 'other';
    spans.push({ begin: start + offset, end: Math.min(start + offset + size, bufferStop), index, role });
  });

  // A physical byte belongs to one slice even when multiple views alias it.
  spans.sort((a, b) => a.begin - b.begin || a.index - b.index);
  let cursor = start;
  for (const span of spans) {
    const begin = Math.max(cursor, span.begin);
    if (begin >= span.end) continue;
    if (cursor < begin) add('gap', 'Buffer gap', cursor, begin, 'Bytes outside the declared buffer views.');
    add(span.role, `${roles[span.role][0]} · bufferView[${span.index}]`, begin, span.end,
      `${roles[span.role][0]} at buffer offset ${begin - start}.`);
    cursor = span.end;
  }
  if (cursor < bufferStop) add('gap', 'Buffer gap', cursor, bufferStop, 'Bytes outside the declared buffer views.');

  const alignedStop = Math.min(stop, start + Math.ceil(length / 4) * 4);
  if (bufferStop < alignedStop) {
    add('pad', 'BIN padding', bufferStop, alignedStop, 'Zero fill to the next four-byte boundary.');
    for (let i = bufferStop; i < alignedStop; i++) {
      if (bytes[i] !== 0) issue('NONZERO_PADDING', 'BIN alignment padding must be zero.', i, i);
    }
  }
  if (alignedStop < stop) {
    add('excess', 'Excess BIN data', alignedStop, stop, 'Data beyond the aligned embedded buffer.');
    issue('EXCESS_BIN', `${stop - alignedStop} bytes follow the aligned embedded buffer.`, alignedStop, stop - 1);
  }
}

export function parseGlb(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const totals = new Map<Role, BloatSlice>();
  const data: GlbData = {};
  const result: ParsedFile = {
    formatId: 'glb', formatName: 'glTF 2.0 Binary', regions, diagnostics, bloat: [], data,
    summary: 'Incomplete or unsupported GLB header.',
  };
  const issue: Issue = (code, message, start, end) => {
    diagnostics.push({ code, severity: 'error', message, ...(end >= start && { start, end }) });
  };
  const add: Add = (role, name, start, stop, summary) => {
    const [label, colorIndex, category] = roles[role];
    const region = { id: `glb-${start}`, name, start, end: stop - 1, summary, category, colorIndex };
    regions.push(region);
    let slice = totals.get(role);
    if (!slice) {
      slice = { label, colorIndex, regionId: region.id, bytes: 0 };
      totals.set(role, slice);
      result.bloat.push(slice);
    }
    slice.bytes += stop - start;
    return region;
  };

  const size = bytes.length;
  if (size < 12) {
    if (size) add('header', 'Partial header', 0, size, 'Incomplete 12-byte GLB header.');
    issue('SHORT_HEADER', `Expected a 12-byte header, found ${size} bytes.`, 0, size - 1);
    return result;
  }
  const version = view.getUint32(4, true);
  const length = view.getUint32(8, true);
  const header = add('header', 'GLB header', 0, 12, 'Signature, container version and declared file length.');
  header.fields = [
    { key: 'Magic', value: String.fromCharCode(...bytes.subarray(0, 4)), offset: 0, length: 4 },
    { key: 'Version', value: String(version), offset: 4, length: 4 },
    { key: 'File length', value: String(length), offset: 8, length: 4 },
  ];
  if (length !== size) issue('FILE_LENGTH', `Header declares ${length} bytes, file contains ${size}.`, 8, 11);
  if (!detectGlb(bytes)) issue('BAD_MAGIC', 'Expected glTF signature.', 0, 3);
  if (version !== 2) issue('BAD_VERSION', `Unsupported GLB container version ${version}.`, 4, 7);
  if (!detectGlb(bytes) || version !== 2) {
    if (size > 12) add('unknown', 'Remaining data', 12, size, 'Unknown container layout.');
    return result;
  }

  const limit = Math.max(12, Math.min(length, size));
  let count = 0;
  let scene: JsonObject | undefined;
  let jsonRegion: ByteRegion | undefined;
  let hasJson = false;
  let cursor = 12;
  while (cursor < limit) {
    if (count === 4096) {
      add('unknown', 'Remaining chunks', cursor, limit, 'Chunk inspection limit reached.');
      diagnostics.push({
        severity: 'warning', code: 'CHUNK_LIMIT', message: 'Stopped after inspecting 4096 chunks.',
        start: cursor, end: limit - 1,
      });
      break;
    }
    if (limit - cursor < 8) {
      add('header', 'Partial chunk header', cursor, limit, 'Incomplete chunk length and type.');
      issue('SHORT_CHUNK_HEADER', 'Chunk header requires eight bytes.', cursor, limit - 1);
      break;
    }
    const chunkLength = view.getUint32(cursor, true);
    const type = view.getUint32(cursor + 4, true);
    const name = type === JSON_CHUNK ? 'JSON' : type === BIN_CHUNK ? 'BIN' : `0x${type.toString(16)}`;
    const start = cursor + 8;
    const stop = Math.min(limit, start + chunkLength);
    const chunk = add('header', `${name} chunk header`, cursor, start, `${name} declares ${chunkLength} payload bytes.`);
    chunk.fields = [
      { key: 'Chunk length', value: String(chunkLength), offset: cursor, length: 4 },
      { key: 'Chunk type', value: name, offset: cursor + 4, length: 4 },
    ];
    if (chunkLength % 4) issue('CHUNK_ALIGNMENT', 'Chunk length must be four-byte aligned.', cursor, cursor + 3);
    if (start + chunkLength > limit) issue('SHORT_CHUNK', 'Chunk extends past the available container.', cursor, cursor + 3);
    if (type === JSON_CHUNK) {
      hasJson = true;
      if (count !== 0) issue('JSON_ORDER', 'JSON must occur exactly once as the first chunk.', cursor + 4, cursor + 7);
      const region = start < stop ? add('json', 'Scene JSON', start, stop, 'UTF-8 glTF scene document.') : undefined;
      if (count === 0 && stop === start + chunkLength) {
        try {
          const value: unknown = JSON.parse(utf8.decode(bytes.subarray(start, stop)));
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
          scene = object(value);
          jsonRegion = region;
          if (object(scene.asset).version !== '2.0') {
            issue('ASSET_VERSION', 'Expected asset.version "2.0".', start, stop - 1);
          }
          data.scene = {
            scenes: list(scene.scenes).length, nodes: list(scene.nodes).length,
            meshes: list(scene.meshes).length, images: list(scene.images).length,
          };
          if (region) region.fields = Object.entries(data.scene).map(([key, n]) => ({ key, value: String(n) }));
        } catch {
          issue('INVALID_JSON', 'Expected a UTF-8 JSON object.', region?.start ?? cursor, region?.end ?? start - 1);
        }
      }
    } else if (type === BIN_CHUNK && !data.bin) {
      if (count !== 1) issue('BIN_ORDER', 'The BIN chunk must be second.', cursor + 4, cursor + 7);
      data.bin = { start, stop };
      inspectBin(bytes, start, stop, scene, jsonRegion, add, issue);
    } else {
      if (type === BIN_CHUNK) issue('DUPLICATE_BIN', 'Only one BIN chunk is allowed.', cursor + 4, cursor + 7);
      if (start < stop) add('unknown', `${name} payload`, start, stop, 'Opaque chunk payload.');
    }
    cursor = stop;
    count++;
  }
  if (!hasJson) issue('MISSING_JSON', 'GLB requires a JSON scene chunk.', 8, 11);
  const buffer = list(scene?.buffers)[0];
  if (!data.bin && buffer && object(buffer).uri === undefined && jsonRegion) {
    issue('MISSING_BIN', 'The scene declares an embedded buffer but the BIN chunk is missing.', jsonRegion.start, jsonRegion.end);
  }
  if (limit < size) {
    add('excess', 'Trailing data', limit, size, 'Bytes after the declared GLB container.');
    issue('TRAILING_DATA', `${size - limit} trailing bytes after the container.`, limit, size - 1);
  }
  result.summary = `GLB v2 · ${count} chunks${data.scene ? ` · ${data.scene.meshes} meshes · ${data.scene.images} images` : ''}`;
  return result;
}
