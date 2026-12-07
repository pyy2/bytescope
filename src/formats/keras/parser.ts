import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { parseZip, type ZipData, type ZipMember } from '../zip/parser';

const CONFIG = 'config.json';
const METADATA = 'metadata.json';
const WEIGHTS = new Set(['model.weights.h5', 'model.weights.npz', 'model.weights']);
const utf8 = new TextDecoder('utf-8', { fatal: true });
const MAX_JSON_BYTES = 8 * 1024 * 1024;
const MAX_JSON_VALUES = 200_000;

interface Span {
  start: number;
  end: number;
}

export interface KerasLayer extends Span {
  id: string;
  name: string;
  className: string;
  inputs: string[];
  fields: DecodedField[];
}

export interface KerasData {
  members: ZipMember[];
  modelName?: string;
  modelClass?: string;
  version?: string;
  saved?: string;
  layers: KerasLayer[];
}

function hasMagic(bytes: Uint8Array) {
  return bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;
}

export function detectKeras(bytes: Uint8Array, fileName?: string): boolean {
  if (!hasMagic(bytes)) return false;
  if (fileName && /\.keras$/i.test(fileName)) return true;
  const { members } = parseZip(bytes).data as ZipData;
  const names = new Set(members.filter(member => member.local?.fields?.some(field =>
    field.key === 'Filename' && field.value === member.name)).map(member => member.name));
  return names.has(CONFIG) && (names.has(METADATA) || [...WEIGHTS].some(name => names.has(name)));
}

interface JsonNode extends Span {
  value: Map<string, JsonNode> | JsonNode[] | string | number | boolean | null;
}

class JsonIssue extends Error {
  constructor(readonly code: string, message: string, readonly at: number) {
    super(message);
  }
}

// Tokenize on the original bytes. UTF-16 string indices would give incorrect
// hex selections for every layer following a multibyte character.
function readJson(bytes: Uint8Array, span: Span): JsonNode {
  let at = span.start;
  let count = 0;
  function fail(message: string): never {
    throw new JsonIssue('invalid-json', message, Math.min(at, span.end));
  }
  function space() {
    while (at <= span.end && [32, 9, 10, 13].includes(bytes[at])) at++;
  }
  function take(byte: number) {
    if (at > span.end || bytes[at] !== byte) return false;
    at++;
    return true;
  }
  function string() {
    const start = at;
    if (!take(34)) fail('Expected a quoted string.');
    while (at <= span.end) {
      if (take(34)) {
        try {
          return JSON.parse(utf8.decode(bytes.subarray(start, at))) as string;
        } catch {
          throw new JsonIssue('invalid-json', 'Invalid JSON string or UTF-8 encoding.', start);
        }
      }
      if (bytes[at] === 92) at++;
      at++;
    }
    return fail('Unterminated JSON string.');
  }
  function read(depth: number): JsonNode {
    space();
    const start = at;
    if (depth > 96 || ++count > MAX_JSON_VALUES) {
      throw new JsonIssue('json-limit', 'JSON nesting or value count exceeds the inspection limit.', at);
    }
    let value: JsonNode['value'];
    if (take(123)) {
      const fields = new Map<string, JsonNode>();
      space();
      if (!take(125)) {
        do {
          space();
          const key = string();
          space();
          if (!take(58)) fail('Expected a colon after a property name.');
          if (fields.has(key)) fail('Duplicate property makes object interpretation ambiguous.');
          fields.set(key, read(depth + 1));
          space();
        } while (take(44));
        if (!take(125)) fail('Expected the end of an object.');
      }
      value = fields;
    } else if (take(91)) {
      const items: JsonNode[] = [];
      space();
      if (!take(93)) {
        do {
          items.push(read(depth + 1));
          space();
        } while (take(44));
        if (!take(93)) fail('Expected the end of an array.');
      }
      value = items;
    } else if (at <= span.end && bytes[at] === 34) {
      value = string();
    } else {
      while (at <= span.end && ![32, 9, 10, 13, 44, 93, 125].includes(bytes[at])) at++;
      try {
        const scalar: unknown = JSON.parse(utf8.decode(bytes.subarray(start, at)));
        if (scalar !== null && typeof scalar !== 'number' && typeof scalar !== 'boolean') {
          return fail('Expected a JSON scalar.');
        }
        value = scalar;
      } catch {
        throw new JsonIssue('invalid-json', 'Invalid JSON value.', Math.min(start, span.end));
      }
    }
    return { start, end: at - 1, value };
  }
  const root = read(0);
  space();
  if (at <= span.end) fail('Unexpected bytes after the JSON document.');
  return root;
}

function prop(node: JsonNode | undefined, key: string) {
  return node?.value instanceof Map ? node.value.get(key) : undefined;
}

function text(node?: JsonNode) {
  return typeof node?.value === 'string' ? node.value : undefined;
}

function walk(node: JsonNode, visit: (node: JsonNode) => void) {
  visit(node);
  if (Array.isArray(node.value) || node.value instanceof Map) {
    for (const child of node.value.values()) walk(child, visit);
  }
}

function field(key: string, node: JsonNode, value = String(node.value)): DecodedField {
  return { key, value, offset: node.start, length: node.end - node.start + 1 };
}

function report(list: FormatDiagnostic[], severity: FormatDiagnostic['severity'], code: string,
  message: string, span?: Span) {
  list.push({ severity, code, message, ...(span && { start: span.start, end: span.end }) });
}

function inspectObjects(root: JsonNode, diagnostics: FormatDiagnostic[]) {
  walk(root, node => {
    const classField = prop(node, 'class_name');
    const cls = text(classField);
    if (!cls) return;
    if (cls === 'Lambda' || cls === '__lambda__') {
      const message = cls === 'Lambda'
        ? 'Lambda layer can deserialize Python callables. Embedded marshal bytecode can execute arbitrary code during unsafe loading.'
        : 'Serialized Python lambda marker. Unsafe deserialization of its code field can execute arbitrary Python code.';
      report(diagnostics, 'error', 'keras-lambda', message, classField);
    }
    const registered = prop(node, 'registered_name');
    const name = text(registered);
    const module = text(prop(node, 'module')) ?? '';
    const builtIn = /^(?:keras|tensorflow\.keras)(?:\.|$)/.test(module) || module === 'builtins';
    const fn = cls === 'function' ? prop(node, 'config') : undefined;
    const fnName = text(fn);
    const target = fnName?.includes('>') ? fn : registered;
    if (fnName?.includes('>') || (name && (name.includes('>') || !builtIn || name !== cls))) {
      report(diagnostics, 'warning', 'keras-custom-object',
        `Registered object "${text(target)}" can invoke application-supplied deserialization hooks.`, target);
    }
  });
}

function inputsOf(node: JsonNode | undefined) {
  const inputs = new Set<string>();
  if (node) walk(node, item => {
    // Keras 3 uses config.keras_history triples. Older inbound connections
    // use the same three fields followed by a fourth (call arguments).
    const tuple = item.value;
    if (Array.isArray(tuple) && typeof tuple[0]?.value === 'string' &&
        typeof tuple[1]?.value === 'number' && typeof tuple[2]?.value === 'number' &&
        tuple.length >= 4) inputs.add(tuple[0].value);
    const history = prop(item, 'keras_history')?.value;
    if (Array.isArray(history) && typeof history[0]?.value === 'string') inputs.add(history[0].value);
  });
  return [...inputs];
}

function readModel(root: JsonNode, payload: ByteRegion, data: KerasData, diagnostics: FormatDiagnostic[]) {
  inspectObjects(root, diagnostics);
  const config = prop(root, 'config');
  data.modelClass = text(prop(root, 'class_name'));
  data.modelName = text(prop(config, 'name'));
  const layers = prop(config, 'layers');
  if (!Array.isArray(layers?.value)) {
    report(diagnostics, 'warning', 'no-layer-list', 'Model configuration has no serialized layer list.', config ?? root);
    return;
  }
  payload.children = [];
  for (const layer of layers.value) {
    const spec = prop(layer, 'config');
    const classField = prop(layer, 'class_name');
    const className = text(classField);
    if (!classField || !className) {
      report(diagnostics, 'warning', 'invalid-layer', 'Layer record has no class name.', layer);
      continue;
    }
    const nameField = prop(spec, 'name') ?? prop(layer, 'name');
    const name = text(nameField) ?? `Layer ${data.layers.length + 1}`;
    const fields = [field('Class', classField)];
    if (nameField && text(nameField)) fields.push(field('Name', nameField));
    for (const key of ['units', 'filters', 'activation', 'dtype', 'rate', 'batch_shape']) {
      const attr = prop(spec, key);
      if (!attr) continue;
      if (typeof attr.value === 'number' || typeof attr.value === 'string') fields.push(field(key, attr));
      if (key === 'batch_shape' && Array.isArray(attr.value)) {
        fields.push(field('Shape', attr, attr.value.map(d => typeof d.value === 'number' ? d.value : '?').join(' × ')));
      }
    }
    const inputs = inputsOf(prop(layer, 'inbound_nodes'));
    if (!inputs.length && data.modelClass === 'Sequential' && data.layers.length) {
      inputs.push(data.layers[data.layers.length - 1].name);
    }
    const id = `layer-${layer.start}`;
    const { start, end } = layer;
    data.layers.push({ id, start, end, name, className, inputs, fields });
    payload.children.push({
      id, name, start, end, fields, category: 'metadata', colorIndex: className === 'Lambda' ? 8 : 4,
      summary: `${className} layer${inputs.length ? ' receiving ' + inputs.join(', ') : ''}.`,
    });
  }
}

// Check raw filename bytes because display names in the ZIP index are abbreviated.
function traversal(bytes: Uint8Array, header?: ByteRegion): Span | undefined {
  const name = header?.fields?.find(f => f.key === 'Filename');
  if (name?.offset === undefined || !name.length) return;
  const stop = name.offset + name.length;
  let segment = name.offset;
  for (let i = segment; i <= stop; i++) {
    if (i < stop && bytes[i] !== 47 && bytes[i] !== 92) continue;
    if (i - segment === 2 && bytes[segment] === 46 && bytes[segment + 1] === 46) {
      return { start: segment, end: segment + 1 };
    }
    segment = i + 1;
  }
}

export function parseKeras(bytes: Uint8Array): ParsedFile {
  const data: KerasData = { members: [], layers: [] };
  const parsed: ParsedFile = {
    formatId: 'keras', formatName: 'Keras Model Archive', summary: 'Missing Keras archive header.',
    regions: [], bloat: [], diagnostics: [], data,
  };
  const diagnostics = parsed.diagnostics;
  if (!hasMagic(bytes)) {
    report(diagnostics, 'error', 'missing-zip-header', 'Expected a ZIP local file header.',
      bytes.length ? { start: 0, end: Math.min(3, bytes.length - 1) } : undefined);
    return parsed;
  }
  const zip = parseZip(bytes);
  data.members = (zip.data as ZipData).members;
  parsed.regions = zip.regions;
  parsed.bloat = zip.bloat;
  diagnostics.push(...zip.diagnostics);
  const entries = new Map<string, ZipMember>();
  for (const member of data.members) {
    const unsafe = traversal(bytes, member.local) ?? traversal(bytes, member.directory);
    if (unsafe) report(diagnostics, 'error', 'zip-slip',
      `Parent-directory segment in "${member.name}" can escape the destination during extraction.`, unsafe);
    if (entries.has(member.name)) report(diagnostics, 'warning', 'duplicate-member',
      `Repeated archive member "${member.name}". Inspection uses the last indexed copy.`, member.directory ?? member.local);
    entries.set(member.name, member);
  }
  const anchor = parsed.regions[0] ?? { start: 0, end: 3 };
  if (![...WEIGHTS].some(name => entries.has(name))) {
    report(diagnostics, 'warning', 'missing-weights', 'Archive has no model.weights member.', anchor);
  }
  for (const name of [METADATA, CONFIG]) {
    const member = entries.get(name);
    if (!member) {
      report(diagnostics, 'warning', 'missing-member', `Archive has no root ${name}.`, anchor);
      continue;
    }
    const { payload, local, directory } = member;
    const encrypted = (local && (bytes[local.start + 6] & 1)) || (directory && (bytes[directory.start + 8] & 1));
    const stored = member.method === 'Stored' && local && bytes[local.start + 8] === 0 && bytes[local.start + 9] === 0;
    if (!stored || encrypted || !payload || !member.sizesKnown ||
        member.packed !== member.expanded || payload.end - payload.start + 1 !== member.packed) {
      report(diagnostics, 'warning', 'unreadable-json',
        `${name} requires a complete, unencrypted stored payload for inspection (${member.method}).`, payload ?? local ?? directory);
      continue;
    }
    if (member.packed > MAX_JSON_BYTES) {
      report(diagnostics, 'warning', 'json-limit', `${name} exceeds the 8 MiB JSON inspection limit.`, payload);
      continue;
    }
    let root: JsonNode;
    try {
      root = readJson(bytes, payload);
    } catch (error) {
      if (!(error instanceof JsonIssue)) throw error;
      const at = Math.min(error.at, payload.end);
      report(diagnostics, 'error', error.code, `${name}: ${error.message}`, { start: at, end: at });
      continue;
    }
    if (!(root.value instanceof Map)) {
      report(diagnostics, 'error', 'invalid-document', `${name} must contain a JSON object.`, root);
      continue;
    }
    payload.category = 'metadata';
    if (name === CONFIG) readModel(root, payload, data, diagnostics);
    else {
      const version = prop(root, 'keras_version');
      const saved = prop(root, 'date_saved');
      data.version = text(version);
      data.saved = text(saved);
      payload.fields = [];
      if (version && data.version) payload.fields.push(field('Keras version', version));
      if (saved && data.saved) payload.fields.push(field('Date saved', saved));
    }
  }
  parsed.summary = [data.modelName ?? 'Keras archive', data.modelClass, `${data.layers.length} layers`,
    `${data.members.length} members`, data.version && `Keras ${data.version}`].filter(Boolean).join(' · ');
  return parsed;
}
