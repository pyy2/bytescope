import { useMemo, type ReactNode } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, flattenRegions, formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { MachLayout } from './parser';

const pageSize = 8;
const axis = 262;
const width = 172;

export function Lens({ parsed, bytes, selection, onSelect }: LensProps) {
  const sorted = useMemo(() => flattenRegions(parsed.regions), [parsed.regions]);
  const { slices } = parsed.data as MachLayout;
  const byte = selection.activeBytes[0] ?? selection.hoverByte;
  const selected = sorted.find(r => r.id === selection.regionId) ??
    (byte != null ? findRegionAtOffset(sorted, byte) : undefined);
  const gaps = parsed.regions.filter(r => r.category === 'padding' || r.category === 'trailer');
  const offset = selected?.start ?? byte ?? 0;
  const slice = slices.find(s => s.entry && s.entry.id === selected?.id) ??
    slices.find(s => s.header && offset >= s.base && offset < s.base + s.size) ?? slices[0];
  const rows: { r: ByteRegion; depth: number }[] = [];
  if (slice?.header) rows.push({ r: slice.header, depth: 0 });
  for (const cmd of slice?.commands ?? []) {
    rows.push({ r: cmd, depth: 1 });
    for (const section of cmd.children ?? []) {
      rows.push({ r: section, depth: 2 });
      if (section.content) rows.push({ r: section.content, depth: 3 });
    }
  }
  if (slice?.payload) rows.push({ r: slice.payload, depth: 0 });
  const mapped = slice?.commands.find(cmd => cmd.mapping && (cmd.id === selected?.id ||
    cmd.children?.some(section => section.id === selected?.id || section.content?.id === selected?.id))) ??
    slice?.commands.find(cmd => cmd.mapping && cmd.mapping.fileSize !== '0x0');
  const mapping = mapped?.mapping;
  const selectedIndex = rows.findIndex(({ r }) => r.id === selected?.id);
  const first = Math.floor(Math.max(0, selectedIndex) / pageSize) * pageSize;
  const page = rows.slice(first, first + pageSize);
  const select = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start], hoverByte: null });
  const node = (r: ByteRegion, y: number, children: ReactNode) => (
    <g key={r.id} transform={`translate(0 ${y})`} role="button" tabIndex={0}
      aria-label={r.name + ' at ' + hexOffset(r.start)} aria-pressed={r.id === selected?.id}
      className="cursor-pointer" onClick={() => select(r)}
      onKeyDown={e => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          select(r);
        }
      }}>
      <title>{r.name} · {r.summary} · {hexOffset(r.start)}–{hexOffset(r.end)}</title>
      <rect width="444" height="34" rx="4"
        fill={r.id === selected?.id ? 'color-mix(in oklab, var(--accent) 16%, var(--surface))' : 'transparent'} />
      {children}
    </g>
  );
  const bar = (start: number, length: number, total: number, color: string) => {
    const x = Math.min(width, width * start / total);
    return <>
      <rect x={axis} y="12" width={width} height="10" rx="2" fill="var(--surface-2)" stroke="var(--border)" />
      {x < width && <rect x={axis + x} y="12" width={Math.min(width - x, Math.max(2, width * length / total))}
        height="10" rx="1" fill={color} />}
      {start + length > total && <path d={`M${axis + width - 5} 9 l5 8 -5 8`} fill="none" stroke="var(--text)" strokeWidth="2" />}
    </>;
  };
  const svgStyle = { width: '100%', minWidth: 330, fill: 'var(--text)', fontSize: 12 };
  const clipped = (s: string, max: number) => s.length <= max ? s : s.slice(0, max - 1) + '…';

  function mappingDiagram() {
    if (!mapped || !mapping || !slice) return null;
    const fileSize = Number(mapping.fileSize), vmSize = Number(mapping.vmSize);
    const scale = 408;
    const left = 18;
    const fileX = left + scale * Math.min(1, Number(mapping.file) / slice.size);
    const fileWidth = Math.max(0, Math.min(left + scale - fileX, scale * fileSize / slice.size));
    const backed = vmSize ? scale * Math.min(1, fileSize / vmSize) : 0;
    const vmX = left + (mapping.highVM ? scale - backed : 0);
    const fieldTrack = (label: string, pos: number, y: number, x: number, length: number, color: string) => {
      const jump = () => onSelect({ regionId: mapped.id, activeBytes: [pos], hoverByte: null });
      return <g role="button" tabIndex={0} aria-label={label} className="cursor-pointer"
        onClick={jump} onKeyDown={e => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault();
            jump();
          }
        }}>
        <rect x={left} y={y - 18} width={scale} height="31" fill="transparent" />
        <text x={left} y={y - 4} fontSize="11">{label}</text>
        <rect x={left} y={y} width={scale} height="9" fill="var(--surface-2)" rx="2"
          stroke={selection.activeBytes[0] === pos ? 'var(--accent)' : 'var(--border)'} />
        <rect x={x} y={y} width={length} height="9" fill={color} rx="2" />
      </g>;
    };
    return <figure>
      <figcaption className="font-semibold">{mapped.summary} file-to-memory mapping</figcaption>
      <svg viewBox="0 0 444 82" style={svgStyle} aria-label="File-backed portion of the segment in virtual memory">
        <path d={`M${fileX} 33 H${fileX + fileWidth} L${vmX + backed} 65 H${vmX} Z`}
          fill="color-mix(in oklab, var(--c3) 18%, transparent)" />
        {fieldTrack(`Slice file offset ${mapping.file} · ${fileSize} bytes`, mapped.start + 40, 24, fileX, fileWidth, 'var(--c3)')}
        {fieldTrack(`VM address ${mapping.vm} · ${mapping.vmSize} bytes`, mapped.start + 24, 65, vmX, backed, 'var(--c7)')}
      </svg>
    </figure>;
  }

  return (
    <section className="space-y-3 overflow-x-auto text-xs" aria-label="Mach-O file layout">
      {slice?.entry && <>
        <h3 className="font-semibold">Universal slice directory</h3>
        <svg viewBox={`0 0 444 ${34 * (slices.length + gaps.length + 1)}`} style={svgStyle} aria-label="Architecture extents in file">
          {node(parsed.regions[0], 0, <>
            <text x="8" y="21">Universal header</text>
            <text x="434" y="21" textAnchor="end" fill="var(--muted)">File · {formatByteSize(bytes.length)}</text>
          </>)}
          {slices.map((s, i) => node(s.entry!, 34 * (i + 1), <>
            <path d="M12 0 v17 h12" stroke="var(--border)" fill="none" />
            <text x="32" y="21">{s.entry!.name}</text>
            <text x="148" y="21" fill="var(--muted)">{hexOffset(s.base)}</text>
            {bar(s.base, s.size, bytes.length, s === slice ? 'var(--accent)' : 'var(--c4)')}
          </>))}
          {gaps.map((r, i) => node(r, 34 * (1 + slices.length + i), <>
            <text x="32" y="21">{r.name}</text>
            <text x="148" y="21" fill="var(--muted)">{formatByteSize(r.end - r.start + 1)}</text>
            {bar(r.start, r.end - r.start + 1, bytes.length, regionColorVar(r.colorIndex))}
          </>))}
        </svg>
      </>}
      {slice?.header ? <>
        <div className="flex items-baseline justify-between gap-2">
          <h3 className="font-semibold">{slice.arch} load command map</h3>
          <span className="text-[var(--muted)]">Slice · {formatByteSize(slice.size)}</span>
        </div>
        <svg viewBox={`0 0 444 ${page.length * 34 + 18}`} style={svgStyle} aria-label="Command tree and slice-relative byte extents">
          <text x={axis} y="12" fontSize="10" fill="var(--muted)">+0</text>
          <text x={axis + width} y="12" textAnchor="end" fontSize="10" fill="var(--muted)">+{hexOffset(slice.size)}</text>
          {page.map(({ r, depth }, i) => {
            const x = 8 + 12 * depth;
            const color = regionColorVar(r.colorIndex);
            return node(r, 18 + i * 34, <>
              {depth > 0 && <path d={`M${x - 12} 0 v17 h12`} stroke="var(--muted)" fill="none" />}
              <circle cx={x} cy="17" r="4" fill={color} />
              <text x={x + 10} y="14">{depth === 3 ? 'File bytes' : r.name}</text>
              <text x={x + 10} y="28" fontSize="10" fill="var(--muted)">{clipped(r.summary, 35)}</text>
              {bar(r.start - slice.base, r.end - r.start + 1, slice.size, color)}
            </>);
          })}
        </svg>
        {rows.length > pageSize && <nav className="flex justify-between" aria-label="Load command pages">
          <button disabled={!first} onClick={() => select(rows[first - pageSize].r)}>Previous</button>
          <span>{first + 1}–{first + page.length} of {rows.length}</span>
          <button disabled={first + pageSize >= rows.length} onClick={() => select(rows[first + pageSize].r)}>Next</button>
        </nav>}
        {mappingDiagram()}
      </> : <p className="text-[var(--muted)]">{parsed.diagnostics.find(d => d.start === (slice?.entry?.start ?? 0) + 8)?.message ??
        'No complete 64-bit header is available for this image.'}</p>}
    </section>
  );
}
