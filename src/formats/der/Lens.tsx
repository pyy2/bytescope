import { useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, flattenRegions, hexOffset, regionColorVar } from '../../core/rangeIndex';

export function DerLens({ parsed, selection, onSelect }: LensProps) {
  const nodes = useMemo(() => flattenRegions(parsed.regions), [parsed.regions]);
  const byte = selection.activeBytes[0];
  const selected = nodes.find(node => node.id === selection.regionId)
    ?? (byte !== undefined ? findRegionAtOffset(nodes, byte) : undefined)
    ?? nodes[0];
  if (!selected) return <p className="text-xs text-[var(--muted)]">No TLV elements to inspect.</p>;

  const path = nodes.filter(node => node.start <= selected.start && node.end >= selected.end);
  const parts = selected.fields?.filter(field => field.offset !== undefined && field.length) ?? [];
  const valueStart = parts[1] && parts[1].offset! + parts[1].length!;
  const segments = [...parts];
  if (parts.length === 2 && valueStart !== undefined && valueStart <= selected.end) {
    segments.push({ key: 'Value', offset: valueStart, length: selected.end - valueStart + 1, value: selected.summary });
  }

  function select(node: ByteRegion) {
    onSelect({ regionId: node.id, activeBytes: [node.start] });
  }

  function branch(node: ByteRegion) {
    const color = regionColorVar(node.colorIndex);
    return (
      <button key={node.id} type="button" onClick={() => select(node)}
        aria-pressed={selected.id === node.id}
        className="grid w-full gap-1 rounded border p-2 text-left"
        style={{
          borderLeft: '3px solid ' + color,
          borderColor: selected.id === node.id ? 'var(--accent)' : color,
          background: 'color-mix(in oklab, ' + color + ' 9%, var(--surface))',
        }}>
        <span className="flex items-baseline justify-between gap-2">
          <strong>{node.name}</strong>
          <span className="font-mono text-[var(--muted)]">{hexOffset(node.start)}</span>
        </span>
        <span className="break-all text-[var(--muted)]">{node.summary}</span>
      </button>
    );
  }

  const root = parsed.regions[0];
  const envelope = root.children ?? [];
  const zones = root.name === 'Certificate'
    ? [...(envelope[0].children ?? []), ...envelope.slice(1), ...parsed.regions.slice(1)]
    : [];
  const fileSize = parsed.regions[parsed.regions.length - 1].end + 1;
  const children = selected.children ?? [];
  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      {zones.length > 0 && (
        <figure className="space-y-2">
          <figcaption className="flex justify-between">
            <strong>Certificate structure</strong>
            <span className="font-mono text-[var(--muted)]">{fileSize} B</span>
          </figcaption>
          <svg viewBox="0 0 600 32" className="block w-full" aria-label="Certificate fields by byte offset">
            {zones.map((zone, i) => {
              const x = 600 * zone.start / fileSize;
              const width = 600 * (zone.end + 1 - zone.start) / fileSize;
              const current = zone.start <= selected.start && zone.end >= selected.end;
              return (
                <g key={zone.id} role="button" tabIndex={0} aria-label={zone.name} aria-pressed={current}
                  className="cursor-pointer" onClick={() => select(zone)}
                  onKeyDown={event => {
                    if (event.key === 'Enter' || event.key === ' ') {
                      event.preventDefault();
                      select(zone);
                    }
                  }}>
                  <title>{zone.name} · {hexOffset(zone.start)}–{hexOffset(zone.end)}</title>
                  <rect x={x} y={2} width={width} height={28} rx={2}
                    fill={regionColorVar(i % 8 + 1)} fillOpacity={current ? 0.85 : 0.32}
                    stroke={current ? 'var(--accent)' : 'var(--surface)'} />
                  {width > zone.name.length * 7 + 8 && (
                    <text x={x + width / 2} y={20} textAnchor="middle" fontSize={11} fill="var(--text)">
                      {zone.name}
                    </text>
                  )}
                </g>
              );
            })}
          </svg>
        </figure>
      )}
      <nav aria-label="ASN.1 ancestors" className="flex flex-wrap items-center gap-1">
        {path.map((node, index) => (
          <button key={node.id} type="button" onClick={() => select(node)}
            aria-current={node === selected ? 'location' : undefined}
            className="rounded px-1 py-0.5 hover:bg-[var(--surface-2)]">
            {index > 0 && <span aria-hidden="true" className="mr-1 text-[var(--muted)]">›</span>}
            {node.name}
          </button>
        ))}
      </nav>

      <div className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <header className="flex flex-wrap items-baseline justify-between gap-1">
          <h3 className="font-semibold">{selected.name}</h3>
          <span className="font-mono text-[var(--muted)]">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
        </header>
        <div className="flex gap-1">
          {segments.map((part, i) => {
            const offset = part.offset!;
            const size = part.length!;
            const active = byte >= offset && byte < offset + size;
            const color = ['var(--c1)', 'var(--c3)', 'var(--c5)'][i];
            return (
              <button key={part.key} type="button" aria-pressed={active}
                onClick={() => onSelect({ regionId: selected.id, activeBytes: [offset] })}
                className="min-w-0 rounded border py-1 text-center"
                style={{
                  flex: Math.max(1, Math.log2(size + 1)),
                  borderColor: active ? 'var(--accent)' : 'var(--border)',
                  background: 'color-mix(in oklab, ' + color + ' 20%, var(--surface))',
                }}>
                <span className="block font-semibold">{part.key}</span>
                <span className="font-mono">{size} B</span>
              </button>
            );
          })}
        </div>
        <p className="break-all font-mono">{selected.summary}</p>
      </div>

      {children.length > 0 && (
        <div className="space-y-2">
          <h4 className="text-[var(--muted)]">Children · {children.length}</h4>
          <div className="grid gap-1 border-l border-[var(--border)] pl-3">{children.map(branch)}</div>
        </div>
      )}
      {parsed.regions.length > 1 && (
        <nav aria-label="File regions" className="grid gap-1">{parsed.regions.map(branch)}</nav>
      )}
    </section>
  );
}
