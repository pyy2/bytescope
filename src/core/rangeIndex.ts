import type { ByteRegion } from './types';

export function flattenRegions(regions: ByteRegion[]): ByteRegion[] {
  const flat: ByteRegion[] = [];
  const visit = (list: ByteRegion[]) => {
    for (const r of list) {
      flat.push(r);
      if (r.children && r.children.length > 0) {
        visit(r.children);
      }
    }
  };
  visit(regions);
  return flat.sort((a, b) => (a.start - b.start) || ((a.end - a.start) - (b.end - b.start)));
}

/**
 * O(log N) binary search for the most specific region covering `offset`.
 * Expects `sorted` from `flattenRegions`.
 */
export function findRegionAtOffset(sorted: ByteRegion[], offset: number): ByteRegion | null {
  let lo = 0;
  let hi = sorted.length - 1;
  let candidateIdx = -1;

  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (sorted[mid].start <= offset) {
      candidateIdx = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }

  if (candidateIdx === -1) return null;

  // Walk backwards across overlapping nested regions to pick the tightest match
  let best: ByteRegion | null = null;
  for (let i = candidateIdx; i >= 0; i--) {
    const r = sorted[i];
    if (offset >= r.start && offset <= r.end) {
      if (!best || (r.end - r.start) < (best.end - best.start)) {
        best = r;
      }
    } else if (r.end < offset && best) {
      break;
    }
  }
  return best;
}

export function computeAccountedStats(totalBytes: number, regions: ByteRegion[]): {
  accountedBytes: number;
  unaccountedBytes: number;
  trailingBytes: number;
} {
  if (totalBytes <= 0 || regions.length === 0) {
    return { accountedBytes: 0, unaccountedBytes: totalBytes, trailingBytes: totalBytes };
  }
  const intervals = regions
    .filter((r) => r.end >= r.start)
    .map((r) => [Math.max(0, r.start), Math.min(totalBytes - 1, r.end)] as const)
    .sort((a, b) => a[0] - b[0]);

  let accounted = 0;
  let curStart = -1;
  let curEnd = -1;
  let maxEnd = -1;

  for (const [s, e] of intervals) {
    if (e > maxEnd) maxEnd = e;
    if (curStart === -1) {
      curStart = s;
      curEnd = e;
    } else if (s <= curEnd + 1) {
      curEnd = Math.max(curEnd, e);
    } else {
      accounted += curEnd - curStart + 1;
      curStart = s;
      curEnd = e;
    }
  }
  if (curStart !== -1) {
    accounted += curEnd - curStart + 1;
  }

  return {
    accountedBytes: accounted,
    unaccountedBytes: Math.max(0, totalBytes - accounted),
    trailingBytes: Math.max(0, totalBytes - 1 - maxEnd),
  };
}

export function hex2(n: number): string {
  return (n & 0xff).toString(16).toUpperCase().padStart(2, '0');
}

export function hexOffset(n: number, width = 4): string {
  return '0x' + Math.max(0, n).toString(16).toUpperCase().padStart(width, '0');
}

export function asciiChar(n: number): string {
  return n >= 32 && n <= 126 ? String.fromCharCode(n) : '·';
}

export function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function regionColorVar(colorIndex: number): string {
  const clamped = ((colorIndex - 1) % 8 + 8) % 8 + 1;
  return `var(--c${clamped})`;
}
