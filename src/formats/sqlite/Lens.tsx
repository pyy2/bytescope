import React from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';

export const SqliteLens: React.FC<LensProps> = ({ parsed, selection, onSelect }) => {
  const regions = parsed.regions;
  const activeId = selection.regionId;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-xs">
        <span className="font-semibold">SQLite Page B-Tree Layout</span>
        <span className="font-mono text-[var(--muted)]">Click any block to inspect bytes</span>
      </div>

      <svg
        role="img"
        aria-label="SQLite B-Tree page block diagram"
        viewBox="0 0 360 220"
        className="w-full h-[210px] block"
      >
        {regions.map((r, i) => {
          const y = 8 + i * 28;
          if (y > 192) return null;
          const hot = activeId === r.id;
          const color = regionColorVar(r.colorIndex);
          return (
            <g
              key={r.id}
              onClick={() => onSelect({ regionId: r.id, activeBytes: [r.start] })}
              onMouseEnter={() => onSelect({ regionId: r.id })}
              className="cursor-pointer"
              opacity={hot || !activeId ? 1 : 0.5}
            >
              <rect
                x="10"
                y={y}
                width="340"
                height="24"
                rx="4"
                fill={`color-mix(in oklab, ${color} ${hot ? '28%' : '16%'}, transparent)`}
                stroke={color}
                strokeWidth={hot ? 2 : 1}
              />
              <text
                x="18"
                y={y + 16}
                fontSize="12"
                fill="var(--text)"
                fontFamily="ui-monospace, SFMono-Regular, monospace"
              >
                {hexOffset(r.start, 2)} · {r.name} ({r.end - r.start + 1} B)
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};
