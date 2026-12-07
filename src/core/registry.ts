import React from 'react';
import type { FormatPlugin, LensProps, ParsedFile } from './types';
import { formatByteSize, hex2 } from './rangeIndex';

const formatModules = import.meta.glob<{ format: FormatPlugin }>('../formats/*/index.ts', {
  eager: true,
});

const registeredFormats: FormatPlugin[] = Object.values(formatModules)
  .map((m) => m.format)
  .filter((f): f is FormatPlugin => Boolean(f && f.id))
  .sort((a, b) => a.name.localeCompare(b.name));

function computeEntropy(bytes: Uint8Array): number {
  if (bytes.length === 0) return 0;
  const counts = new Uint32Array(256);
  for (let i = 0; i < bytes.length; i++) counts[bytes[i]]++;
  let entropy = 0;
  for (let i = 0; i < 256; i++) {
    if (counts[i] === 0) continue;
    const p = counts[i] / bytes.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

const RawBinaryLens: React.FC<LensProps> = ({ bytes, parsed }) => {
  const entropy = computeEntropy(bytes);
  const pct = Math.min(100, (entropy / 8) * 100);
  const magic = Array.from(bytes.slice(0, 8)).map(hex2).join(' ');

  return React.createElement(
    'div',
    { className: 'space-y-3 text-xs' },
    React.createElement(
      'div',
      { className: 'flex items-center justify-between' },
      React.createElement('span', { className: 'font-medium' }, 'Shannon Entropy'),
      React.createElement(
        'span',
        { className: 'font-mono text-[var(--muted)]' },
        `${entropy.toFixed(2)} / 8.00 bits/byte`,
      ),
    ),
    React.createElement(
      'div',
      { className: 'h-3 w-full rounded bg-[var(--surface-2)] overflow-hidden border border-[var(--border)]' },
      React.createElement('div', {
        className: 'h-full',
        style: { width: `${pct}%`, backgroundColor: 'var(--accent)' },
      }),
    ),
    React.createElement(
      'p',
      { className: 'text-[var(--muted)]' },
      `No specialized format plugin matched yet. Leading bytes: ${magic || '(empty)'} (${formatByteSize(bytes.length)}). ${parsed.summary}`,
    ),
  );
};

export const rawBinaryFormat: FormatPlugin = {
  id: 'raw',
  name: 'Raw Binary',
  extensions: ['*'],
  tagline: 'Universal entropy & hex fallback inspector',
  detect: () => true,
  parse: (bytes: Uint8Array): ParsedFile => {
    const entropy = computeEntropy(bytes);
    const regions =
      bytes.length > 0
        ? [
            {
              id: 'raw-body',
              name: 'Raw Payload',
              start: 0,
              end: bytes.length - 1,
              colorIndex: 1 as const,
              category: 'payload' as const,
              summary: `${formatByteSize(bytes.length)} unstructured binary stream (entropy ${entropy.toFixed(2)} bits/byte)`,
              fields: [
                { key: 'Size', value: formatByteSize(bytes.length) },
                { key: 'Entropy', value: `${entropy.toFixed(3)} bits/byte` },
              ],
            },
          ]
        : [];
    return {
      formatId: 'raw',
      formatName: 'Raw Binary',
      summary: entropy > 7.2 ? 'High entropy (likely compressed or encrypted).' : 'Structured or plaintext binary.',
      regions,
      diagnostics:
        entropy > 7.5
          ? [
              {
                severity: 'info',
                code: 'HIGH_ENTROPY',
                message: `High Shannon entropy (${entropy.toFixed(2)} bits/byte) indicates compression or encryption.`,
                start: 0,
                end: Math.max(0, bytes.length - 1),
              },
            ]
          : [],
      bloat: [{ label: 'Raw Payload', bytes: bytes.length, colorIndex: 1, regionId: 'raw-body' }],
    };
  },
  Lens: RawBinaryLens,
  samples: [],
};

export function getAllFormats(): FormatPlugin[] {
  return registeredFormats;
}

const HEURISTIC_IDS = new Set(['dns', 'bson', 'msgpack', 'cbor', 'protobuf', 'safetensors', 'onnx']);

export function detectFormat(bytes: Uint8Array, fileName?: string): FormatPlugin {
  const ext = fileName?.includes('.') ? fileName.split('.').pop()?.toLowerCase() : undefined;

  if (ext) {
    for (const fmt of registeredFormats) {
      if (!fmt.extensions.includes(ext)) continue;
      try {
        if (fmt.detect(bytes, fileName)) return fmt;
      } catch {
        // Ignore plugin detect errors
      }
    }
  }

  for (const fmt of registeredFormats) {
    if (HEURISTIC_IDS.has(fmt.id)) continue;
    try {
      if (fmt.detect(bytes, fileName)) return fmt;
    } catch {
      // Never let a single plugin's detect() crash detection
    }
  }

  for (const fmt of registeredFormats) {
    if (!HEURISTIC_IDS.has(fmt.id)) continue;
    try {
      if (fmt.detect(bytes, fileName)) return fmt;
    } catch {
      // Ignore heuristic detect errors
    }
  }

  return rawBinaryFormat;
}
