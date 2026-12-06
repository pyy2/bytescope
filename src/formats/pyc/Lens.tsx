import type { ByteRegion, LensProps } from '../../core/types';
import { formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';

function selectionPath(regions: ByteRegion[], id: string | null, offset?: number): ByteRegion[] {
  for (const node of regions) {
    if (offset !== undefined && (offset < node.start || offset > node.end)) continue;
    if (node.id === id && offset === undefined) return [node];
    const children = selectionPath(node.children ?? [], id, offset);
    if (children.length || offset !== undefined) return [node, ...children];
  }
  return [];
}

export function PycLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const header = parsed.regions.filter(node => node.category === 'header');
  const root = parsed.regions.find(node => node.start === 16);
  const pathById = selectionPath(parsed.regions, selection.regionId);
  const path = pathById.length ? pathById : selectionPath(parsed.regions, null, selection.activeBytes[0]);
  const selected = path.at(-1);
  const branches = path.filter(node => node.children?.length);
  const branch = branches.at(-1) ?? root;
  const fields = branch?.children ?? [];
  const select = (node: ByteRegion, offset = node.start) =>
    onSelect({ regionId: node.id, activeBytes: [offset] });

  function card(node: ByteRegion) {
    const active = selected?.id === node.id;
    const color = regionColorVar(node.colorIndex);
    return (
      <button key={node.id} type="button" aria-pressed={active} onClick={() => select(node)}
        className="min-w-0 rounded border px-2 py-1.5 text-left"
        style={{
          borderColor: active ? 'var(--accent)' : 'var(--border)',
          borderLeft: `3px solid ${color}`,
          background: active ? `color-mix(in oklab, ${color} 20%, var(--surface))` : 'var(--surface)',
        }}>
        <span className="block font-mono text-[var(--muted)]">{hexOffset(node.start)}–{hexOffset(node.end)}</span>
        <strong className="break-all">{node.name}{node.children?.length ? ' ›' : ''}</strong>
        <span className="block break-all">{node.summary}</span>
      </button>
    );
  }

  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <h3 className="font-semibold">Cache header</h3>
      <div className="grid gap-px rounded bg-[var(--surface-2)] p-1 font-mono"
        style={{ gridTemplateColumns: 'repeat(16, minmax(0, 1fr))' }}>
        {Array.from(bytes.subarray(0, 16), (value, i) => {
          const node = header.find(item => i >= item.start && i <= item.end)!;
          const color = regionColorVar(node.colorIndex);
          const hot = selection.activeBytes.includes(i) || selection.hoverByte === i;
          return (
            <button key={i} type="button" onClick={() => select(node, i)}
              aria-label={`${node.name}, byte ${i}, 0x${hex2(value)}`}
              className="py-2 text-center text-[10px]"
              style={{
                borderBottom: `3px solid ${color}`,
                outline: hot ? '1px solid var(--accent)' : undefined,
                background: `color-mix(in oklab, ${color} ${selected?.id === node.id ? 34 : 14}%, var(--surface))`,
              }}>
              {hex2(value)}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-1.5">{header.map(card)}</div>
      {bytes.length >= 8 && (
        <button type="button" onClick={() => select(header[1])}
          className="flex flex-wrap gap-x-4 rounded bg-[var(--surface-2)] px-2 py-1 font-mono">
          <span>bit 0 · hash based = {bytes[4] & 1}</span>
          <span>bit 1 · check source = {(bytes[4] >> 1) & 1}</span>
        </button>
      )}
      {branch && (
        <section className="space-y-2 border-t border-[var(--border)] pt-2">
          <h3 className="font-semibold">Marshal object inspector</h3>
          <nav aria-label="Marshal object path" className="flex flex-wrap gap-1">
            {(branches.length ? branches : [branch]).map(node => (
              <button key={node.id} type="button" onClick={() => select(node)}
                className="rounded bg-[var(--surface-2)] px-2 py-1 font-mono">
                {node.name}
              </button>
            ))}
          </nav>
          <p>{branch.summary} · {formatByteSize(branch.end - branch.start + 1)}</p>
          {fields.length > 0 && (
            <svg viewBox="0 0 600 18" preserveAspectRatio="none" className="h-5 w-full"
              aria-label="Serialized field sizes" role="img">
              {fields.map(node => {
                const scale = 600 / (branch.end - branch.start + 1);
                return (
                  <rect key={node.id} x={(node.start - branch.start) * scale} y="1"
                    width={(node.end - node.start + 1) * scale} height="16"
                    onClick={() => select(node)} className="cursor-pointer"
                    fill={regionColorVar(node.colorIndex)}
                    stroke={selected?.id === node.id ? 'var(--accent)' : 'var(--surface)'}>
                    <title>{node.name} · {node.end - node.start + 1} B</title>
                  </rect>
                );
              })}
            </svg>
          )}
          <div className="grid max-h-80 grid-cols-2 gap-1.5 overflow-auto">{fields.map(card)}</div>
        </section>
      )}
      {parsed.regions.filter(node => node.start >= 16 && node !== root).map(card)}
    </section>
  );
}
