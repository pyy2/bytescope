import { useMemo, useState } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';

function memberName(parent: ByteRegion, index: number) {
  const members = parent.children!;
  const node = members[index];
  if (index % 2 === 1 && node.name.startsWith('Value ')) {
    const key = members[index - 1];
    return key.summary + ' → ' + node.name.split(' · ')[1];
  }
  return node.name;
}

const pageSize = 32;

export function MsgpackLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const [pageChoice, setPageChoice] = useState({ parent: '', index: 0 });
  const byId = useMemo(() => {
    const map = new Map<string, ByteRegion>();
    function visit(node: ByteRegion) {
      map.set(node.id, node);
      node.children?.forEach(visit);
    }
    parsed.regions.forEach(visit);
    return map;
  }, [parsed]);

  const selected = byId.get(selection.regionId ?? '');
  const offset = selected?.start ?? selection.activeBytes[0] ?? 0;
  const root = parsed.regions.find(r => r.start <= offset && offset <= r.end) ?? parsed.regions[0];
  if (!root) return <p className="text-xs text-[var(--muted)]">No type tag to inspect.</p>;

  const path = [root];
  let focus = root;
  while (focus !== selected) {
    const child = focus.children?.find(r => r.start <= offset && offset <= r.end);
    if (!child) break;
    path.push(child);
    focus = child;
  }
  const parent = focus.children?.length ? focus : path[path.length - 2] ?? focus;
  const members = parent.children ?? [];
  const selectedIndex = members.indexOf(focus);
  const context = parent.id + '/' + focus.id;
  const lastPage = Math.max(0, Math.ceil(members.length / pageSize) - 1);
  const page = pageChoice.parent === context
    ? Math.min(lastPage, pageChoice.index)
    : Math.floor(Math.max(0, selectedIndex) / pageSize);
  const select = (node: ByteRegion) => {
    setPageChoice({ parent: '', index: 0 });
    onSelect({ regionId: node.id, activeBytes: [node.start] });
  };
  const color = regionColorVar(focus.colorIndex);

  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="MessagePack value tree">
      <nav aria-label="Value path" className="flex flex-wrap items-center gap-1">
        {path.map((node, index) => (
          <button type="button" key={node.id} onClick={() => select(node)}
            className="rounded px-1.5 py-1 hover:bg-[var(--surface-2)]">
            {index > 0 && <span aria-hidden="true">› </span>}
            {node.name}
          </button>
        ))}
      </nav>

      <div className="rounded border bg-[var(--surface)] p-3" style={{ borderColor: color }}>
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <strong>{focus.fields?.[0]?.value ?? focus.name}</strong>
          <span className="font-mono text-[var(--muted)]">{hexOffset(focus.start)}–{hexOffset(focus.end)}</span>
        </div>
        <p className="my-2 break-all font-mono">{focus.summary}</p>
        <svg viewBox="0 0 100 6" preserveAspectRatio="none" className="h-3 w-full rounded"
          role="img" aria-label={'Selected span in ' + bytes.length + '-byte file'}>
          <rect width="100" height="6" fill="var(--surface-2)" />
          <rect x={100 * focus.start / bytes.length} y="0"
            width={100 * (focus.end - focus.start + 1) / bytes.length} height="6" fill={color} />
        </svg>
      </div>

      {members.length > 0 && (
        <div className="ml-2 space-y-1 border-l-2 border-[var(--border)] pl-2">
          {members.slice(page * pageSize, (page + 1) * pageSize).map((node, i) => {
            const tint = regionColorVar(node.colorIndex);
            return (
              <button key={node.id} type="button" aria-pressed={node === focus}
                onClick={() => select(node)}
                className="grid w-full grid-cols-[auto_1fr_auto] items-baseline gap-x-2 rounded border p-2 text-left"
                style={{
                  borderColor: node === focus ? 'var(--accent)' : 'var(--border)',
                  background: 'color-mix(in oklab, ' + tint + ' 10%, var(--surface))',
                }}>
                <span className="font-mono" style={{ color: tint }}>{hexOffset(node.start)}</span>
                <strong className="truncate">{memberName(parent, page * pageSize + i)}</strong>
                <span aria-hidden="true">{node.children?.length ? '▸' : '·'}</span>
                <span className="col-start-2 truncate font-mono text-[var(--muted)]">{node.summary}</span>
              </button>
            );
          })}
          {lastPage > 0 && (
            <div className="flex justify-between">
              <button disabled={!page} onClick={() => setPageChoice({ parent: context, index: page - 1 })}>Previous</button>
              <span>{page + 1} / {lastPage + 1}</span>
              <button disabled={page === lastPage} onClick={() => setPageChoice({ parent: context, index: page + 1 })}>Next</button>
            </div>
          )}
        </div>
      )}
      {parsed.regions.length > 1 && (
        <div className="flex gap-3 border-t border-[var(--border)] pt-2">
          {parsed.regions.map(node => (
            <button type="button" key={node.id} onClick={() => select(node)}>{node.name}</button>
          ))}
        </div>
      )}
    </section>
  );
}
