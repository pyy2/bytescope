import type { ReactNode } from 'react';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { TiffData } from './parser';

export function TiffLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as TiffData;
  const header = parsed.regions.find(region => region.id === 'header');
  const byOffset = new Map(data.directories.map(directory => [directory.region.start, directory]));
  const offset = selection.activeBytes[0];
  const covers = (region: ByteRegion, at: number) => at >= region.start && at <= region.end;
  const selected = (region: ByteRegion) => selection.regionId === region.id
    || (!selection.regionId && covers(region, offset));
  const current = data.directories.find(({ region }) => selection.regionId === region.id
    || selection.regionId?.startsWith(region.id + '-'))
    ?? data.directories.find(({ region, tags, strips }) => covers(region, offset)
      || tags.some(tag => tag.storage && covers(tag.storage, offset))
      || strips.some(strip => covers(strip, offset)))
    ?? data.directories[0];

  function node(region: ByteRegion, label: ReactNode, at = region.start) {
    const color = regionColorVar(region.colorIndex);
    const active = selected(region) && (at === region.start || at === offset);
    return (
      <button
        type="button"
        title={region.name + ' · ' + hexOffset(at)}
        aria-pressed={active}
        className="rounded border px-2 py-1 text-left"
        style={{
          borderColor: active ? 'var(--accent)' : 'var(--border)',
          background: `color-mix(in oklab, ${color} ${active ? 30 : 10}%, var(--surface))`,
          color: 'var(--text)',
        }}
        onClick={() => onSelect({ regionId: region.id, activeBytes: [at] })}
      >
        {label}
      </button>
    );
  }

  const blocks = current
    ? [current.region, ...current.tags.flatMap(tag => tag.storage ? [tag.storage] : []), ...current.strips]
      .sort((a, b) => a.start - b.start)
    : [];

  return (
    <div className="space-y-4 text-xs" style={{ color: 'var(--text)' }}>
      <section>
        <h3 className="mb-2 font-semibold">Byte order</h3>
        {header && node(header, data.order
          ? `${data.order} · ${data.order === 'II' ? 'Little-endian' : 'Big-endian'}`
          : 'Incomplete or invalid signature')}
        {data.links.length === 0 && <p>{parsed.diagnostics[0]?.message}</p>}
      </section>
      {data.links.length > 0 && (
        <section>
          <h3 className="mb-2 font-semibold">Directory pointer graph</h3>
          <div className="max-h-64 space-y-1 overflow-auto">
            {data.links.map((link, i) => {
              const target = byOffset.get(link.target);
              const sourceName = link.owner ? hexOffset(link.owner.region.start) : 'Header';
              return (
                <div key={i} className="flex flex-wrap items-center gap-1 font-mono">
                  {node(link.source, `${sourceName} · ${link.label} @ ${hexOffset(link.at)}`, link.at)}
                  <span aria-hidden="true" style={{ color: 'var(--muted)' }}>──→</span>
                  {target ? node(target.region, hexOffset(link.target)) : (
                    <span>{link.target === 0 && link.label === 'Next IFD' ? 'End' : hexOffset(link.target) + ' · unresolved'}</span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
      {current && (
        <>
          <section>
            <h3 className="mb-2 font-semibold">{current.region.name} · {hexOffset(current.region.start)}</h3>
            <div className="max-h-72 overflow-auto rounded border" style={{ borderColor: 'var(--border)' }}>
              <table className="w-full text-left">
                <thead className="sticky top-0" style={{ background: 'var(--surface-2)' }}>
                  <tr>{['Tag', 'Type × count', 'Value'].map(label => <th key={label} className="p-1">{label}</th>)}</tr>
                </thead>
                <tbody>{current.tags.map(tag => (
                  <tr key={tag.entry.id}>
                    <td className="p-1">{node(tag.entry, tag.entry.name)}</td>
                    <td className="p-1 font-mono">{tag.entry.summary}</td>
                    <td className="p-1 font-mono">{tag.storage ? node(tag.storage, tag.preview) : tag.preview}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          </section>
          <section>
            <h3 className="mb-2 font-semibold">File offset map</h3>
            <div className="mb-1 flex justify-between font-mono" style={{ color: 'var(--muted)' }}>
              <span>0</span><span>{hexOffset(bytes.length - 1)}</span>
            </div>
            <div className="max-h-64 space-y-1 overflow-auto">
              {blocks.map(block => (
                <div key={block.id}>
                  {node(block, (
                    <span className="flex flex-wrap items-center gap-2">
                      <svg viewBox="0 0 120 10" width="120" height="10" aria-hidden="true">
                        <rect width="120" height="10" rx="2" fill="var(--surface-2)" />
                        <rect x={120 * block.start / bytes.length} height="10"
                          width={Math.max(1, 120 * (block.end - block.start + 1) / bytes.length)}
                          fill={regionColorVar(block.colorIndex)} />
                      </svg>
                      <span>{block.name}</span>
                      <span className="font-mono">{hexOffset(block.start)}–{hexOffset(block.end)}</span>
                    </span>
                  ))}
                </div>
              ))}
            </div>
          </section>
        </>
      )}
    </div>
  );
}
