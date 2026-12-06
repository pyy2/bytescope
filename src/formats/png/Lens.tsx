import type { ReactNode } from 'react';
import type { LensProps } from '../../core/types';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { PngChunk, PngData } from './parser';

function Mark({ label, pressed, action, children }: {
  label: string; pressed: boolean; action: () => void; children: ReactNode;
}) {
  return (
    <g role="button" tabIndex={0} aria-label={label} aria-pressed={pressed} className="cursor-pointer"
      onClick={action} onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          action();
        }
      }}>
      <title>{label}</title>
      {children}
    </g>
  );
}

function ChunkFrame({ chunk, byte, select }: { chunk: PngChunk; byte?: number; select: (offset: number, count: number) => void }) {
  const crc = chunk.dataStart + chunk.declaredLength;
  const parts: [string, number, number][] = [
    ['Length', chunk.start, 4], ['Type', chunk.start + 4, 4],
    ['Data', chunk.dataStart, chunk.dataLength], ['CRC32', crc, chunk.end - crc + 1],
  ];
  return <div className="flex gap-px overflow-hidden rounded border border-[var(--border)]">
    {parts.filter(([, , size]) => size > 0).map(([label, offset, size]) => {
      const active = byte !== undefined && byte >= offset && byte < offset + size;
      return <button type="button" key={label} aria-pressed={active} aria-label={`Select ${chunk.type} ${label}`}
        onClick={() => select(offset, Math.min(size, 16))}
        className="flex-1 px-1 py-1 text-center font-mono"
        style={{ background: active ? 'color-mix(in oklab, var(--accent) 22%, var(--surface))' : 'var(--surface-2)' }}>
        {label}<span className="block text-[var(--muted)]">{formatByteSize(size)}</span>
      </button>;
    })}
  </div>;
}

export function PngLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const data = parsed.data as PngData;
  const regions = parsed.regions, byte = selection.activeBytes[0];
  const selected = regions.find(r => r.id === selection.regionId) ?? regions.find(r => byte >= r.start && byte <= r.end);
  const select = (id: string, offset: number, count = 1) =>
    onSelect({ regionId: id, activeBytes: Array.from({ length: count }, (_, i) => offset + i) });
  if (!regions.length) return <p className="text-xs text-[var(--muted)]">{parsed.summary}</p>;
  const index = selected ? regions.indexOf(selected) : 0;
  const first = Math.floor(index / 7) * 7, page = regions.slice(first, first + 7);
  const start = page[0].start, stop = page[page.length - 1].end + 1;
  const x = (offset: number) => 116 + (offset - start) / (stop - start) * 260;
  const header = data.chunks.find(c => c.type === 'IHDR');
  const palette = data.chunks.find(c => c.type === 'PLTE');
  const paletteSize = Math.min(256, Math.floor((palette?.dataLength ?? 0) / 3));
  const depth = header?.bitDepth ?? 0;
  const focus = data.chunks.find(c => c.start === selected?.start);
  const evidence = selected?.fields?.slice().reverse().find(f => f.offset !== undefined && f.length &&
    byte >= f.offset && byte < f.offset + f.length);
  const headerId = header ? `chunk-${data.chunks.indexOf(header)}` : '';
  const paletteId = palette ? `chunk-${data.chunks.indexOf(palette)}` : '';
  const paletteIndex = palette && selected?.id === paletteId ? Math.floor((byte - palette.dataStart) / 3) : -1;
  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex items-baseline justify-between">
        <strong>Chunk timeline</strong><span className="font-mono text-[var(--muted)]">{formatByteSize(bytes.length)}</span>
      </div>
      <svg viewBox={`0 0 468 ${page.length * 24 + 29}`} className="w-full rounded bg-[var(--surface-2)] font-mono"
        aria-label="Chunk byte ranges and CRC integrity" fontSize="11" fill="var(--text)">
        <text x="10" y="15" fill="var(--muted)">SECTION</text>
        <text x="116" y="15" fill="var(--muted)">{hexOffset(start)}</text>
        <text x="376" y="15" textAnchor="end" fill="var(--muted)">{hexOffset(stop - 1)}</text>
        <text x="456" y="15" textAnchor="end" fill="var(--muted)">CRC32</text>
        {page.map((r, i) => {
          const y = 24 + i * 24, hot = selected?.id === r.id, color = regionColorVar(r.colorIndex);
          const chunk = r.id.startsWith('chunk-') ? data.chunks[Number(r.id.slice(6))] : undefined;
          const crc = chunk ? (chunk.crcValid === null ? 'partial' : chunk.crcValid ? 'verified' : 'failed') : '—';
          return (
            <Mark key={r.id} label={`${r.name} at ${hexOffset(r.start)}, CRC ${crc}`} pressed={hot} action={() => select(r.id, r.start)}>
              <rect x="2" y={y - 3} width="464" height="22" rx="4"
                fill={hot ? `color-mix(in oklab, ${color} 18%, var(--surface))` : 'transparent'} />
              <text x="10" y={y + 12}>{r.name}</text>
              <path d={`M116 ${y + 6}H376`} stroke="var(--border)" />
              <rect x={x(r.start)} y={y} width={Math.max(2, x(r.end + 1) - x(r.start))} height="12" rx="2" fill={color} />
              {hot && byte >= r.start && byte <= r.end &&
                <path d={`M${x(byte)} ${y - 2}v16`} stroke="var(--text)" strokeWidth="2" />}
              <text x="456" y={y + 12} textAnchor="end">{crc}</text>
            </Mark>
          );
        })}
      </svg>
      {regions.length > 7 && <div className="flex items-center justify-between">
        <button disabled={first === 0} onClick={() => select(regions[first - 1].id, regions[first - 1].start)}>← Previous</button>
        <span>{first + 1}–{first + page.length} of {regions.length}</span>
        <button disabled={first + 7 >= regions.length} onClick={() => select(regions[first + 7].id, regions[first + 7].start)}>Next →</button>
      </div>}
      {selected && <p className="text-[var(--muted)]">{hexOffset(selected.start)}–{hexOffset(selected.end)} · {selected.summary}</p>}
      {selected && focus && <div className="space-y-1">
        <ChunkFrame chunk={focus} byte={byte} select={(offset, count) => select(selected.id, offset, count)} />
        {evidence && <p className="break-all font-mono">{evidence.key} · {evidence.value}</p>}
      </div>}
      {header && data.channels > 0 && [1, 2, 4, 8, 16].includes(depth) && <>
        <div className="flex items-baseline justify-between border-t border-[var(--border)] pt-3">
          <strong>Channel layout</strong><span>{depth * data.channels} bits / pixel</span>
        </div>
        <svg viewBox="0 0 460 62" className="w-full" aria-label="Unfiltered pixel layout" fontSize="12" fill="var(--text)">
          {data.channelNames.map((name, i) => {
            const width = 448 / data.channels, left = 6 + i * width;
            const hot = selected?.id === headerId && selection.activeBytes.includes(header.dataStart + 9);
            const color = `var(--c${[1, 3, 5, 7][i]})`;
            return (
              <Mark key={name} label={`${name} channel · IHDR color type`} pressed={hot}
                action={() => select(headerId, header.dataStart + 9)}>
                <rect x={left + 1} y="2" width={width - 2} height="30" rx="4" stroke={hot ? 'var(--accent)' : color}
                  fill={`color-mix(in oklab, ${color} 24%, var(--surface))`} />
                <text x={left + width / 2} y="22" textAnchor="middle">{name}</text>
              </Mark>
            );
          })}
          <Mark label={`${depth} bits per sample · IHDR bit depth`} pressed={selected?.id === headerId && byte === header.dataStart + 8}
            action={() => select(headerId, header.dataStart + 8)}>
            <rect x="6" y="36" width="448" height="24" fill="var(--surface-2)" />
            {Array.from({ length: depth * data.channels + 1 }, (_, bit) =>
              <path key={bit} d={`M${6 + bit * 448 / (depth * data.channels)} 36v${bit % depth ? 4 : 8}`}
                stroke={selected?.id === headerId && byte === header.dataStart + 8 ? 'var(--accent)' : 'var(--muted)'} />)}
            <text x="230" y="57" textAnchor="middle">{depth} bits per sample</text>
          </Mark>
        </svg>
      </>}
      {palette && paletteSize > 0 && <div className="space-y-1">
        <strong>PLTE · {paletteSize} RGB entries</strong>
        <div className="flex flex-wrap gap-1">{Array.from({ length: paletteSize }, (_, i) => {
          const offset = palette.dataStart + 3 * i;
          const rgb = `rgb(${bytes[offset]}, ${bytes[offset + 1]}, ${bytes[offset + 2]})`;
          const label = `Palette index ${i} · ${rgb}`;
          return <button type="button" key={offset} title={label} aria-label={label} aria-pressed={i === paletteIndex}
            className="size-5 rounded-sm border border-[var(--border)] aria-pressed:outline-2 outline-[var(--accent)]"
            style={{ backgroundColor: rgb }} onClick={() => select(paletteId, offset, 3)} />;
        })}</div>
        {paletteIndex >= 0 && paletteIndex < paletteSize && <div>Index {paletteIndex} · RGB {bytes.subarray(
          palette.dataStart + paletteIndex * 3, palette.dataStart + paletteIndex * 3 + 3).join(' / ')}</div>}
      </div>}
    </div>
  );
}
