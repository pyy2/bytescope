import React from 'react';
import { cleanup, render } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { detectFormat, getAllFormats } from '../registry';

beforeAll(() => {
  if (typeof URL.createObjectURL !== 'function') {
    URL.createObjectURL = () => 'blob:mock';
  }
  if (typeof URL.revokeObjectURL !== 'function') {
    URL.revokeObjectURL = () => {};
  }
});

describe('all 57 format plugins end-to-end integration & truncation fuzzing', () => {
  const formats = getAllFormats();

  it('auto-discovers all 57 format plugins via import.meta.glob', () => {
    expect(formats.length).toBe(57);
  });

  it('builds, parses valid byte bounds, and renders every Lens across all built-in samples', () => {
    let totalSamples = 0;

    for (const fmt of formats) {
      expect(fmt.samples.length, `${fmt.id} samples`).toBeGreaterThanOrEqual(1);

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

    expect(totalSamples).toBeGreaterThanOrEqual(110);
  });

  it('survives arbitrary truncation slices across all 57 formats without throwing', () => {
    for (const fmt of formats) {
      const sample = fmt.samples[0];
      const full = sample.build();
      const cuts = [0, 1, 3, 7, 15, Math.floor(full.length / 2)];
      for (const len of cuts) {
        const slice = full.subarray(0, Math.min(len, full.length));
        expect(() => fmt.detect(slice, sample.fileName), `${fmt.id} detect(${len})`).not.toThrow();
        expect(() => fmt.parse(slice, sample.fileName), `${fmt.id} parse(${len})`).not.toThrow();
      }
    }
  });

  it('avoids cross-format detection collisions between ZIP, PyTorch, Keras, Pickle, TFLite, NumPy, and GGUF', () => {
    const byId = new Map(formats.map((f) => [f.id, f]));
    const check = (id: string, withName: boolean) => {
      const fmt = byId.get(id)!;
      const sample = fmt.samples[0];
      const bytes = sample.build();
      const detected = detectFormat(bytes, withName ? sample.fileName : undefined);
      expect(detected.id, `${id} (withName=${withName})`).toBe(id);
    };

    check('zip', false);
    check('pytorch', true);
    check('pytorch', false);
    check('keras', true);
    check('keras', false);
    check('pickle', false);
    check('tflite', false);
    check('npy', false);
    check('gguf', false);
  });
});
