import type { BloatSlice, ByteRegion, FormatDiagnostic, ParsedFile } from '../../core/types';

export interface TtfPoint {
  idx: number;
  x: number;
  y: number;
  dx: number;
  dy: number;
  xOffset: number;
  yOffset: number;
}

export interface TtfParsedData {
  xMin: number;
  yMin: number;
  xMax: number;
  yMax: number;
  points: TtfPoint[];
}

export function detectTtf(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.length >= 4) {
    const isTrueType = bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00;
    const isOtto = bytes[0] === 0x4f && bytes[1] === 0x54 && bytes[2] === 0x54 && bytes[3] === 0x4f;
    if (isTrueType || isOtto) return true;
  }
  return Boolean(fileName && /\.(ttf|otf)$/i.test(fileName));
}

export function parseTtf(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  if (bytes.length < 12) {
    diagnostics.push({
      severity: 'error',
      code: 'TRUNCATED_SFNT',
      message: `Expected at least 12 bytes for sfnt offset table, found ${bytes.length}.`,
      start: 0,
      end: Math.max(0, bytes.length - 1),
    });
    return {
      formatId: 'ttf',
      formatName: 'TrueType / OpenType Font',
      summary: 'Truncated font file.',
      regions,
      diagnostics,
      bloat,
    };
  }

  const numTables = dv.getUint16(4, false);
  regions.push({
    id: 'sfnt',
    name: 'sfnt Offset Table',
    start: 0,
    end: 11,
    colorIndex: 1,
    category: 'header',
    summary: `TrueType v1.0 header declaring ${numTables} table${numTables === 1 ? '' : 's'}.`,
    fields: [
      { key: 'sfntVersion', value: '0x00010000 (TrueType)', offset: 0, length: 4 },
      { key: 'numTables', value: String(numTables), offset: 4, length: 2 },
    ],
  });

  let data: TtfParsedData | undefined;

  if (bytes.length >= 58 && numTables === 1) {
    const contours = dv.getInt16(12, false);
    const xMin = dv.getInt16(14, false);
    const yMin = dv.getInt16(16, false);
    const xMax = dv.getInt16(18, false);
    const yMax = dv.getInt16(20, false);

    regions.push({
      id: 'bbox',
      name: 'Glyph Bounding Box',
      start: 12,
      end: 21,
      colorIndex: 2,
      category: 'metadata',
      summary: `${contours} contours, bbox (${xMin}, ${yMin})..(${xMax}, ${yMax}).`,
      fields: [
        { key: 'numberOfContours', value: String(contours), offset: 12, length: 2 },
        { key: 'bbox', value: `(${xMin}, ${yMin}) to (${xMax}, ${yMax})`, offset: 14, length: 8 },
      ],
    });

    regions.push({
      id: 'endpts',
      name: 'endPtsOfContours',
      start: 22,
      end: 25,
      colorIndex: 3,
      category: 'index',
      summary: `Contour 0 ends at Pt ${dv.getUint16(22, false)}, Contour 1 ends at Pt ${dv.getUint16(24, false)}.`,
    });

    regions.push({
      id: 'flags',
      name: 'Hinting & Point Flags',
      start: 26,
      end: 33,
      colorIndex: 4,
      category: 'metadata',
      summary: 'instructionLength = 0 + 6 on-curve point flags (0x01).',
    });

    const points: TtfPoint[] = [];
    let cx = 0;
    let cy = 0;
    for (let i = 0; i < 6; i++) {
      const dx = dv.getInt16(34 + i * 2, false);
      const dy = dv.getInt16(46 + i * 2, false);
      cx += dx;
      cy += dy;
      points.push({ idx: i, x: cx, y: cy, dx, dy, xOffset: 34 + i * 2, yOffset: 46 + i * 2 });
    }

    regions.push({
      id: 'xcoords',
      name: 'X-Coordinate Deltas',
      start: 34,
      end: 45,
      colorIndex: 5,
      category: 'payload',
      summary: `6 delta-encoded int16 X offsets: ${points.map((p) => p.dx).join(', ')}.`,
      fields: points.map((p) => ({ key: `Pt ${p.idx} dx`, value: `${p.dx} -> x=${p.x}`, offset: p.xOffset, length: 2 })),
    });

    regions.push({
      id: 'ycoords',
      name: 'Y-Coordinate Deltas',
      start: 46,
      end: 57,
      colorIndex: 6,
      category: 'payload',
      summary: `6 delta-encoded int16 Y offsets: ${points.map((p) => p.dy).join(', ')}.`,
      fields: points.map((p) => ({ key: `Pt ${p.idx} dy`, value: `${p.dy} -> y=${p.y}`, offset: p.yOffset, length: 2 })),
    });

    if (bytes.length > 58) {
      regions.push({
        id: 'pad',
        name: 'Alignment & Checksum',
        start: 58,
        end: bytes.length - 1,
        colorIndex: 2,
        category: 'trailer',
        summary: `${bytes.length - 58} B table alignment padding + checksum tag.`,
      });
    }

    data = { xMin, yMin, xMax, yMax, points };
  } else if (bytes.length > 12) {
    regions.push({
      id: 'tables',
      name: 'SFNT Table Directory & Data',
      start: 12,
      end: bytes.length - 1,
      colorIndex: 2,
      category: 'payload',
      summary: `${numTables} OpenType tables across ${bytes.length - 12} bytes.`,
    });
  }

  for (const r of regions) {
    bloat.push({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id });
  }

  return {
    formatId: 'ttf',
    formatName: 'TrueType / OpenType Font',
    summary: data ? `TrueType glyph with ${data.points.length} on-curve vertices.` : `OpenType font (${numTables} tables).`,
    regions,
    diagnostics,
    bloat,
    data,
  };
}
