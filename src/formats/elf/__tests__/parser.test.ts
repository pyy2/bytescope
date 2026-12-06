import { describe, expect, it } from 'vitest';
import { detectElf, parseElf } from '../parser';
import { samples } from '../sample';

describe('ELF64', () => {
  const clean = samples[0].build();

  it('detects the entire magic', () => {
    expect(detectElf(clean)).toBe(true);
    expect(detectElf(clean.subarray(0, 3))).toBe(false);
    expect(detectElf(new Uint8Array([127, 69, 76, 0]))).toBe(false);
  });

  it('maps the executable and resolves section names', () => {
    const parsed = parseElf(clean);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.regions[0].fields).toEqual([
      { key: 'OS ABI', value: 'System V', offset: 7, length: 1 },
      { key: 'Machine', value: 'x86-64', offset: 18, length: 2 },
      { key: 'Entry point', value: '0x400078', offset: 24, length: 8 },
    ]);
    expect(parsed.regions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'PT_LOAD', start: 64, end: 119 }),
      expect.objectContaining({ name: '.text bytes', start: 120, end: 128 }),
      expect.objectContaining({ name: '.rodata bytes', start: 134, end: 139 }),
      expect.objectContaining({ name: '.symtab bytes', start: 144, end: 191 }),
    ]));
  });

  it('locates the damaged segment', () => {
    expect(parseElf(samples[1].build()).diagnostics).toContainEqual(
      expect.objectContaining({ code: 'load-size', start: 104 })
    );
  });

  it('keeps every region within each truncated view', () => {
    for (let length = 0; length <= clean.length; length++) {
      const parsed = parseElf(clean.subarray(0, length));
      expect(parsed.regions.every(r => r.start >= 0 && r.start <= r.end && r.end < length)).toBe(true);
    }
  });
});
