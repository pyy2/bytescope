import React from 'react';
import type { LensProps } from '../../core/types';
import type { WasmParsedData } from './parser';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';

export const WasmLens: React.FC<LensProps> = ({ parsed, selection, onSelect }) => {
  const data = parsed.data as WasmParsedData | undefined;
  const ops = data?.ops ?? [];
  const codeRegion = parsed.regions.find((r) => r.category === 'code');

  return (
    <div className="space-y-3 text-xs">
      <div className="flex items-center justify-between">
        <span className="font-semibold">WASM Section Pipeline &amp; Disassembly</span>
        <span className="font-mono text-[var(--muted)]">{parsed.regions.length} sections</span>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {parsed.regions.map((r) => {
          const hot = selection.regionId === r.id;
          const col = regionColorVar(r.colorIndex);
          return (
            <button
              key={r.id}
              type="button"
              onClick={() => onSelect({ regionId: r.id, activeBytes: [r.start] })}
              className="px-2 py-1 rounded font-mono text-xs cursor-pointer border"
              style={{
                borderColor: col,
                backgroundColor: `color-mix(in oklab, ${col} ${hot ? '28%' : '14%'}, transparent)`,
              }}
            >
              {r.name}
            </button>
          );
        })}
      </div>

      {ops.length > 0 && (
        <div className="space-y-1">
          <div className="text-[var(--muted)] font-mono">func[0] opcode stream:</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
            {ops.map((op, i) => {
              const hot = selection.activeBytes.includes(op.start);
              const range: number[] = [];
              for (let b = op.start; b <= op.end; b++) range.push(b);
              return (
                <button
                  key={`${op.mnemonic}-${i}`}
                  type="button"
                  onClick={() =>
                    onSelect({
                      regionId: codeRegion?.id ?? null,
                      activeBytes: range,
                    })
                  }
                  className="px-2 py-1.5 rounded font-mono text-left border cursor-pointer"
                  style={{
                    borderColor: hot ? 'var(--accent)' : 'var(--border)',
                    backgroundColor: hot
                      ? 'color-mix(in oklab, var(--c5) 26%, transparent)'
                      : 'var(--surface-2)',
                  }}
                >
                  <div className="font-semibold">{op.mnemonic}</div>
                  <div className="text-[var(--muted)]">{hexOffset(op.start, 2)}</div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
