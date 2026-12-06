import { describe, expect, it } from 'vitest';
import { format as sqliteFormat } from '../sqlite';
import { format as ttfFormat } from '../ttf';
import { format as wasmFormat } from '../wasm';

describe('built-in reference format plugins', () => {
  it('sqlite detects, parses leaf cells, and flags trailing data', () => {
    const clean = sqliteFormat.samples[0].build();
    expect(sqliteFormat.detect(clean, 'users.sqlite')).toBe(true);
    const parsedClean = sqliteFormat.parse(clean);
    expect(parsedClean.diagnostics.length).toBe(0);
    expect(parsedClean.regions.length).toBeGreaterThanOrEqual(6);

    const trailing = sqliteFormat.samples[1].build();
    const parsedTrailing = sqliteFormat.parse(trailing);
    expect(parsedTrailing.diagnostics.some((d) => d.code === 'TRAILING_DATA')).toBe(true);
  });

  it('ttf detects and parses 6 contour vertices', () => {
    const bytes = ttfFormat.samples[0].build();
    expect(ttfFormat.detect(bytes, 'glyph-A.ttf')).toBe(true);
    const parsed = ttfFormat.parse(bytes);
    expect(parsed.regions.length).toBe(7);
    expect(parsed.diagnostics.length).toBe(0);
  });

  it('wasm detects, parses sections, and compiles as a real WebAssembly module', () => {
    const bytes = wasmFormat.samples[0].build();
    expect(wasmFormat.detect(bytes, 'mad.wasm')).toBe(true);
    const parsed = wasmFormat.parse(bytes);
    expect(parsed.diagnostics.length).toBe(0);
    expect(parsed.regions.length).toBe(6);

    const mod = new WebAssembly.Module(new Uint8Array(bytes));
    const inst = new WebAssembly.Instance(mod);
    const mad = inst.exports.mad as (a: number, b: number) => number;
    expect(mad(10, 6)).toBe(22);
  });
});
