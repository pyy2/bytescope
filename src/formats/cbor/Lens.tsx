import type { ByteRegion, LensProps } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';
import { majorNames, type CborNode } from './parser';

function pathAt(regions: ByteRegion[], offset: number) {
  const path: ByteRegion[] = [];
  let level = regions;
  while (level.length) {
    const region = level.find(r => r.start <= offset && offset <= r.end);
    if (!region) break;
    path.push(region);
    level = region.children ?? [];
  }
  return path;
}

function InitialByte({ node, byte }: { node: CborNode; byte: number }) {
  const bits = byte.toString(2).padStart(8, '0');
  let meaning = 'inline value';
  if (node.ai >= 24 && node.ai <= 27) meaning = `${2 ** (node.ai - 24)} argument bytes`;
  if (node.ai >= 28 && node.ai <= 30) meaning = 'reserved';
  if (node.ai === 31) meaning = byte === 255 ? 'break' : 'indefinite';

  return (
    <svg viewBox="0 0 384 83" role="img" className="w-full max-w-md font-mono"
      aria-label={`Initial byte ${bits}, major type ${node.major}, additional information ${node.ai}`}>
      {bits.split('').map((bit, index) => {
        const x = 2 + index * 46 + (index >= 3 ? 10 : 0);
        const color = index < 3 ? `var(--c${node.colorIndex})` : 'var(--accent)';
        return (
          <g key={index}>
            <rect x={x} y={4} width={42} height={36} rx={5} stroke={color}
              fill={`color-mix(in oklab, ${color} 18%, var(--surface))`} />
            <text x={x + 21} y={28} textAnchor="middle" fill="var(--text)">{bit}</text>
          </g>
        );
      })}
      <path d="M3 44v5h133v-5 M151 44v5h226v-5" fill="none" stroke="var(--muted)" />
      <g fontSize={11} fill="var(--text)" textAnchor="middle">
        <text x={69} y={64}>Major {node.major}</text>
        <text x={69} y={78}>{majorNames[node.major]}</text>
        <text x={263} y={64}>Additional information {node.ai}</text>
        <text x={263} y={78}>{meaning}</text>
      </g>
    </svg>
  );
}

export function CborLens({ bytes, parsed, selection, onSelect }: LensProps) {
  if (!parsed.regions.length) return <p>No initial byte to inspect.</p>;
  const idOffset = Number(selection.regionId?.replace('cbor-', ''));
  const offset = selection.activeBytes[0] ?? (Number.isFinite(idOffset) ? idOffset : 0);
  const path = pathAt(parsed.regions, offset);
  const current = path.at(-1) ?? parsed.regions[0];
  const node = 'major' in current ? current as CborNode : undefined;

  function select(region: ByteRegion) {
    onSelect({ regionId: region.id, activeBytes: [region.start] });
  }

  function row(region: ByteRegion) {
    const selected = region === current;
    const color = `var(--c${region.colorIndex})`;
    return (
      <button key={region.id} type="button" onClick={() => select(region)}
        aria-current={selected || undefined}
        className="flex w-full items-center gap-2 rounded border px-2 py-1 text-left"
        style={{ borderColor: selected ? color : 'var(--border)',
          background: selected ? `color-mix(in oklab, ${color} 14%, var(--surface))` : 'var(--surface)' }}>
        <span aria-hidden="true" style={{ color }}>{region.children?.length ? '◇' : '•'}</span>
        <span className="flex-1">{region.name}</span>
        <span className="truncate font-mono" title={region.summary}>{region.summary}</span>
        <span className="text-[var(--muted)]">{hexOffset(region.start)}</span>
      </button>
    );
  }

  // Expand the selected branch. Keep siblings visible for single-click navigation.
  function branch(level: ByteRegion[], depth: number) {
    return level.map(region => (
      <div key={region.id} className="space-y-1">
        {row(region)}
        {region === path[depth] && Boolean(region.children?.length) && (
          <div className="ml-2 space-y-1 border-l border-[var(--border)] pl-2">
            {branch(region.children!, depth + 1)}
          </div>
        )}
      </div>
    ));
  }

  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <div className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <div className="mb-2 flex justify-between gap-2">
          <strong>{node ? 'Initial byte' : current.name}</strong>
          <span className="font-mono">{hexOffset(current.start)} – {hexOffset(current.end)}</span>
        </div>
        {node && <InitialByte node={node} byte={bytes[node.start]} />}
        <div className="mt-2 break-words font-mono">{current.summary}</div>
      </div>
      <h3 className="font-semibold">Value tree</h3>
      <div className="max-h-96 space-y-1 overflow-auto">{branch(parsed.regions, 0)}</div>
    </section>
  );
}
