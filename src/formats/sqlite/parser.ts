import type { BloatSlice, ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

const MAGIC = 'SQLite format 3\0';

export function detectSqlite(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.length >= 16) {
    let match = true;
    for (let i = 0; i < 16; i++) {
      if (bytes[i] !== MAGIC.charCodeAt(i)) {
        match = false;
        break;
      }
    }
    if (match) return true;
  }
  return Boolean(fileName && /\.(sqlite|sqlite3|db)$/i.test(fileName));
}

export function parseSqlite(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.length < 20) {
    diagnostics.push({
      severity: 'error',
      code: 'TRUNCATED_HEADER',
      message: `Expected at least 20 bytes for SQLite header, found ${bytes.length}.`,
      start: 0,
      end: Math.max(0, bytes.length - 1),
    });
    return {
      formatId: 'sqlite',
      formatName: 'SQLite3 Database',
      summary: 'Truncated SQLite3 file.',
      regions,
      diagnostics,
      bloat,
    };
  }

  regions.push({
    id: 'magic',
    name: 'Magic Header',
    start: 0,
    end: 15,
    colorIndex: 1,
    category: 'header',
    summary: '"SQLite format 3\\0" — 16-byte signature identifying SQLite v3.',
    fields: [{ key: 'Magic', value: '"SQLite format 3\\0"', offset: 0, length: 16 }],
  });

  const rawPageSize = dv.getUint16(16, false);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  const writeVer = bytes[18];
  const readVer = bytes[19];

  regions.push({
    id: 'dbcfg',
    name: 'DB Config',
    start: 16,
    end: 19,
    colorIndex: 2,
    category: 'header',
    summary: `Page size ${pageSize} B (${hexOffset(rawPageSize)}), format v${writeVer}/${readVer}.`,
    fields: [
      { key: 'Page Size', value: `${pageSize} B`, offset: 16, length: 2 },
      { key: 'Write / Read Format', value: `v${writeVer} / v${readVer}`, offset: 18, length: 2 },
    ],
  });

  // Compact 64-byte demo page layout vs full 100-byte standard SQLite header
  const btreeStart = pageSize === 64 ? 20 : 100;

  if (btreeStart === 100 && bytes.length >= 100) {
    const pageCount = dv.getUint32(28, false);
    const freelistCount = dv.getUint32(36, false);
    regions.push({
      id: 'std-header',
      name: 'Extended DB Header',
      start: 20,
      end: 99,
      colorIndex: 3,
      category: 'metadata',
      summary: `${pageCount} total pages, ${freelistCount} freelist pages.`,
      fields: [
        { key: 'Database Pages', value: String(pageCount), offset: 28, length: 4 },
        { key: 'Freelist Pages', value: String(freelistCount), offset: 36, length: 4 },
      ],
    });
    if (pageCount > 0 && freelistCount / pageCount > 0.2) {
      diagnostics.push({
        severity: 'warning',
        code: 'HIGH_FREELIST',
        message: `${Math.round((freelistCount / pageCount) * 100)}% of pages are on the freelist; run VACUUM to reclaim space.`,
        start: 36,
        end: 39,
      });
    }
  }

  if (bytes.length >= btreeStart + 8) {
    const flag = bytes[btreeStart];
    const flagName =
      flag === 0x0d
        ? 'Leaf Table B-Tree (0x0D)'
        : flag === 0x05
          ? 'Interior Table B-Tree (0x05)'
          : flag === 0x0a
            ? 'Leaf Index B-Tree (0x0A)'
            : flag === 0x02
              ? 'Interior Index B-Tree (0x02)'
              : `Unknown B-Tree flag (${hexOffset(flag, 2)})`;
    const cellCount = dv.getUint16(btreeStart + 3, false);
    const cellContentStart = dv.getUint16(btreeStart + 5, false) || pageSize;

    regions.push({
      id: 'btree',
      name: 'B-Tree Page Header',
      start: btreeStart,
      end: btreeStart + 7,
      colorIndex: 3,
      category: 'header',
      summary: `${flagName}, ${cellCount} cells, content area @ ${hexOffset(cellContentStart, 2)}.`,
      fields: [
        { key: 'Page Type', value: flagName, offset: btreeStart, length: 1 },
        { key: 'Cell Count', value: String(cellCount), offset: btreeStart + 3, length: 2 },
        { key: 'Cell Content Start', value: hexOffset(cellContentStart, 2), offset: btreeStart + 5, length: 2 },
      ],
    });

    const ptrStart = btreeStart + 8;
    const ptrEnd = Math.min(bytes.length - 1, ptrStart + cellCount * 2 - 1);
    const pointers: number[] = [];
    for (let i = 0; i < cellCount && ptrStart + i * 2 + 1 < bytes.length; i++) {
      pointers.push(dv.getUint16(ptrStart + i * 2, false));
    }

    if (cellCount > 0 && ptrEnd >= ptrStart) {
      regions.push({
        id: 'ptrs',
        name: 'Cell Pointer Array',
        start: ptrStart,
        end: ptrEnd,
        colorIndex: 4,
        category: 'index',
        summary: `Offsets: ${pointers.map((p) => hexOffset(p, 2)).join(', ')} (grows downward).`,
        fields: pointers.map((p, i) => ({
          key: `ptr[${i}]`,
          value: hexOffset(p, 2),
          offset: ptrStart + i * 2,
          length: 2,
        })),
      });
    }

    const freeStart = ptrEnd + 1;
    const freeEnd = Math.min(bytes.length - 1, cellContentStart - 1);
    if (freeEnd >= freeStart) {
      regions.push({
        id: 'free',
        name: 'Unallocated Free Space',
        start: freeStart,
        end: freeEnd,
        colorIndex: 5,
        category: 'padding',
        summary: `${freeEnd - freeStart + 1} B gap between pointer array (↓) and cell payloads (↑).`,
        fields: [{ key: 'Free Gap', value: `${freeEnd - freeStart + 1} bytes`, offset: freeStart }],
      });
    }

    // Emit sorted cell payload regions within the first page
    const sortedPtrs = [...pointers].filter((p) => p < Math.min(bytes.length, pageSize)).sort((a, b) => a - b);
    sortedPtrs.forEach((p, i) => {
      const nextP = i + 1 < sortedPtrs.length ? sortedPtrs[i + 1] : Math.min(bytes.length, pageSize);
      const end = Math.max(p, nextP - 1);
      const rowid = p + 1 <= end ? bytes[p + 1] : 0;
      const ascii = Array.from(bytes.slice(p, end + 1))
        .filter((b) => b >= 32 && b <= 126)
        .map((b) => String.fromCharCode(b))
        .join('');
      regions.push({
        id: `cell-${i}`,
        name: `Leaf Cell @ ${hexOffset(p, 2)}`,
        start: p,
        end,
        colorIndex: (i % 2 === 0 ? 6 : 1),
        category: 'payload',
        summary: `rowid=${rowid}${ascii ? `, text="${ascii}"` : ''}`,
        fields: [
          { key: 'Cell Offset', value: hexOffset(p, 2), offset: p },
          { key: 'Row ID', value: String(rowid), offset: p + 1, length: 1 },
          { key: 'Printable Payload', value: ascii || '(binary)', offset: p },
        ],
      });
    });

    if (pageSize === 64 && bytes.length > 64) {
      regions.push({
        id: 'trailing',
        name: 'Trailing Bytes (Post-Page)',
        start: 64,
        end: bytes.length - 1,
        colorIndex: 7,
        category: 'trailer',
        summary: `${bytes.length - 64} unexpected bytes appended past the 64 B page boundary.`,
      });
      diagnostics.push({
        severity: 'warning',
        code: 'TRAILING_DATA',
        message: `Detected ${bytes.length - 64} trailing bytes past page boundary (possible appended payload).`,
        start: 64,
        end: bytes.length - 1,
      });
    }
  }

  for (const r of regions) {
    bloat.push({
      label: r.name,
      bytes: r.end - r.start + 1,
      colorIndex: r.colorIndex,
      regionId: r.id,
    });
  }

  return {
    formatId: 'sqlite',
    formatName: 'SQLite3 Database',
    summary: `SQLite3 (${pageSize} B pages, ${regions.length} parsed regions).`,
    regions,
    diagnostics,
    bloat,
  };
}
