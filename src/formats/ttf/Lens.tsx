import React from 'react';
import type { LensProps } from '../../core/types';
import type { TtfParsedData } from './parser';

export const TtfLens: React.FC<LensProps> = ({ parsed, selection, onSelect }) => {
  const data = parsed.data as TtfParsedData | undefined;
  const activeId = selection.regionId;

  if (!data) {
    return (
      <p className="text-xs text-[var(--muted)]">
        Standard multi-table OpenType font loaded. Click regions in the Byte Budget bar to inspect tables.
      </p>
    );
  }

  const sx = (x: number) => 40 + x * 1.6;
  const sy = (y: number) => 176 - y * 1.48;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold">TrueType Contour &amp; Em-Square Geometry</span>
        <span className="font-mono text-[var(--muted)]">Click any vertex to jump to (dx, dy)</span>
      </div>

      <svg
        role="img"
        aria-label="TrueType glyph contour outline and vertex handles"
        viewBox="0 0 320 196"
        className="w-full h-[200px] block"
      >
        <rect
          x={sx(data.xMin)}
          y={sy(data.yMax)}
          width={sx(data.xMax) - sx(data.xMin)}
          height={sy(data.yMin) - sy(data.yMax)}
          fill="none"
          stroke="var(--c2)"
          strokeDasharray="4 3"
          strokeWidth={activeId === 'bbox' ? 2 : 1.2}
          className="cursor-pointer"
          onClick={() => onSelect({ regionId: 'bbox', activeBytes: [12, 13, 14, 15] })}
        />
        <polygon
          points={data.points.slice(0, 3).map((p) => `${sx(p.x)},${sy(p.y)}`).join(' ')}
          fill="color-mix(in oklab, var(--c3) 20%, transparent)"
          stroke="var(--c3)"
          strokeWidth="2"
          className="cursor-pointer"
          onClick={() => onSelect({ regionId: 'endpts', activeBytes: [22, 23] })}
        />
        <polygon
          points={data.points.slice(3, 6).map((p) => `${sx(p.x)},${sy(p.y)}`).join(' ')}
          fill="var(--surface)"
          stroke="var(--c6)"
          strokeWidth="2"
          className="cursor-pointer"
          onClick={() => onSelect({ regionId: 'endpts', activeBytes: [24, 25] })}
        />
        {data.points.map((p) => {
          const hot =
            selection.activeBytes.includes(p.xOffset) || selection.activeBytes.includes(p.yOffset);
          return (
            <circle
              key={p.idx}
              cx={sx(p.x)}
              cy={sy(p.y)}
              r={hot ? 6.5 : 4.5}
              fill={p.idx < 3 ? 'var(--c5)' : 'var(--c6)'}
              stroke="var(--text)"
              strokeWidth={hot ? 2 : 1}
              className="cursor-pointer"
              onClick={() =>
                onSelect({
                  regionId: 'xcoords',
                  activeBytes: [p.xOffset, p.xOffset + 1, p.yOffset, p.yOffset + 1],
                })
              }
            />
          );
        })}
        <text x="210" y="34" fontSize="12" fill="var(--muted)" fontFamily="ui-monospace, monospace">
          Outer: CW (0..2)
        </text>
        <text x="210" y="54" fontSize="12" fill="var(--muted)" fontFamily="ui-monospace, monospace">
          Cutout: CCW (3..5)
        </text>
      </svg>
    </div>
  );
};
