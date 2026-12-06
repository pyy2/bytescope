import { describe, expect, it } from 'vitest';
import { computeAccountedStats, findRegionAtOffset, flattenRegions } from '../rangeIndex';
import type { ByteRegion } from '../types';

describe('rangeIndex', () => {
  const sampleRegions: ByteRegion[] = [
    { id: 'hdr', name: 'Header', start: 0, end: 15, colorIndex: 1, category: 'header', summary: '' },
    { id: 'body', name: 'Body', start: 16, end: 47, colorIndex: 2, category: 'payload', summary: '' },
  ];

  it('finds exact region in O(log N)', () => {
    const flat = flattenRegions(sampleRegions);
    expect(findRegionAtOffset(flat, 0)?.id).toBe('hdr');
    expect(findRegionAtOffset(flat, 15)?.id).toBe('hdr');
    expect(findRegionAtOffset(flat, 16)?.id).toBe('body');
    expect(findRegionAtOffset(flat, 47)?.id).toBe('body');
    expect(findRegionAtOffset(flat, 48)).toBeNull();
  });

  it('detects unaccounted trailing bytes', () => {
    const stats = computeAccountedStats(64, sampleRegions);
    expect(stats.accountedBytes).toBe(48);
    expect(stats.unaccountedBytes).toBe(16);
    expect(stats.trailingBytes).toBe(16);
  });
});
