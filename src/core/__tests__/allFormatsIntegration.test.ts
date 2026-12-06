import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { getAllFormats } from '../registry';

describe('all 35 format plugins end-to-end integration', () => {
  const formats = getAllFormats();

  it('auto-discovers all 35 format plugins via import.meta.glob', () => {
    expect(formats.length).toBe(35);
  });

  it('builds, parses valid byte bounds, and renders every Lens across all built-in samples', () => {
    let totalSamples = 0;

    for (const fmt of formats) {
      expect(fmt.samples.length).toBeGreaterThanOrEqual(1);

      for (const sample of fmt.samples) {
        totalSamples++;
        const bytes = sample.build();
        expect(ArrayBuffer.isView(bytes), `${fmt.id}:${sample.id} build()`).toBe(true);
        expect(bytes.length, `${fmt.id}:${sample.id} non-empty`).toBeGreaterThan(0);

        const parsed = fmt.parse(bytes, sample.fileName);
        expect(parsed.formatId).toBe(fmt.id);

        for (const r of parsed.regions) {
          expect(r.start, `${fmt.id}:${sample.id}:${r.id} start >= 0`).toBeGreaterThanOrEqual(0);
          expect(r.end, `${fmt.id}:${sample.id}:${r.id} end >= start`).toBeGreaterThanOrEqual(r.start);
          expect(r.end, `${fmt.id}:${sample.id}:${r.id} end < bytes.length`).toBeLessThan(bytes.length);
        }

        const Lens = fmt.Lens;
        const { container } = render(
          React.createElement(Lens, {
            bytes,
            parsed,
            selection: {
              regionId: parsed.regions[0]?.id ?? null,
              activeBytes: [],
              hoverByte: null,
            },
            onSelect: () => {},
          }),
        );
        expect(container.innerHTML.length, `${fmt.id}:${sample.id} Lens rendered`).toBeGreaterThan(0);
        cleanup();
      }
    }

    expect(totalSamples).toBeGreaterThanOrEqual(65);
  });
});
