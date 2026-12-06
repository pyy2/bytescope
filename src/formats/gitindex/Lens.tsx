import { useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import { stages, type GitIndexData } from './parser';

const pageSize = 8;
const stageColors = ['var(--c3)', 'var(--c6)', 'var(--c2)', 'var(--c5)'];

function painted(color: string, selected: boolean) {
  return {
    borderColor: selected ? 'var(--accent)' : 'var(--border)',
    backgroundColor: `color-mix(in oklab, ${color} ${selected ? 20 : 6}%, var(--surface))`,
  };
}

function Pager({ first, total, jump }: { first: number; total: number; jump: (index: number) => void }) {
  if (total <= pageSize) return null;
  return (
    <nav className="flex items-center justify-between gap-2 text-[var(--muted)]">
      <button type="button" disabled={!first} className="disabled:opacity-40" onClick={() => jump(first - pageSize)}>
        ‹ Previous
      </button>
      <span>{first + 1}–{Math.min(first + pageSize, total)} of {total}</span>
      <button type="button" disabled={first + pageSize >= total} className="disabled:opacity-40"
        onClick={() => jump(first + pageSize)}>
        Next ›
      </button>
    </nav>
  );
}

// A column per merge stage lets repeated pathname rows line up across versions.
function StageTrack({ stage }: { stage: number }) {
  return (
    <svg width="80" height="20" viewBox="0 0 80 20" aria-label={`Stage ${stage}, ${stages[stage]}`}>
      <path d="M10 10H70" stroke="var(--border)" />
      {stages.map((name, i) => (
        <g key={name}>
          <circle cx={10 + i * 20} cy="10" r={i === stage ? 8 : 2}
            fill={i === stage ? stageColors[i] : 'var(--border)'} />
          {i === stage && <text x={10 + i * 20} y="13.5" textAnchor="middle" fontSize="10"
            fontWeight="700" fill="var(--surface)">{stage}</text>}
        </g>
      ))}
    </svg>
  );
}

export function GitIndexLens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as GitIndexData;
  const extensionRows = useMemo(() => data.extensions.flatMap(ext => [
    { region: ext.region, depth: 0, detail: formatByteSize(ext.region.end - ext.region.start - 7) },
    ...ext.nodes.map(node => ({
      region: node.region, depth: 1 + node.depth,
      detail: node.entries < 0 ? 'Invalidated' : `${node.entries} entries`,
    })),
  ]), [data]);
  const byte = selection.activeBytes[0];
  const containsByte = (r: ByteRegion) => byte >= r.start && byte <= r.end;
  const outer = parsed.regions.find(containsByte);
  const selected = outer?.children?.find(containsByte) ?? outer
    ?? parsed.regions.find(r => r.id === selection.regionId)
    ?? extensionRows.find(row => row.region.id === selection.regionId)?.region
    ?? parsed.regions[0];
  if (!selected) return <p className="text-xs text-[var(--muted)]">{parsed.summary}</p>;

  const pick = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start] });
  const entryIndex = data.entries.findIndex(e => e.region === selected);
  const extIndex = extensionRows.findIndex(row => row.region === selected);
  const firstEntry = Math.floor(Math.max(0, entryIndex) / pageSize) * pageSize;
  const firstExt = Math.floor(Math.max(0, extIndex) / pageSize) * pageSize;
  const header = parsed.regions[0];
  const checksum = parsed.regions.at(-1);
  const sections = [
    { title: 'DIRC', meta: data.version ? `v${data.version}` : 'Header', target: header, active: selected === header },
    { title: 'Entries', meta: String(data.entries.length), target: data.entries[0]?.region, active: entryIndex >= 0 },
    { title: 'Extensions', meta: String(data.extensions.length), target: extensionRows[0]?.region, active: extIndex >= 0 },
    { title: 'SHA-1', meta: data.checksum ?? 'Incomplete', target: checksum?.id === 'checksum' ? checksum : undefined, active: selected.id === 'checksum' },
  ];

  return (
    <section className="space-y-4 text-xs text-[var(--text)]">
      <nav aria-label="Index layout" className="grid grid-cols-4 gap-1">
        {sections.map(({ title, meta, target, active }) => (
          <button type="button" key={title} disabled={!target} aria-pressed={active}
            onClick={() => target && pick(target)} className="rounded border px-2 py-1.5 text-left disabled:opacity-50"
            style={painted(target ? regionColorVar(target.colorIndex) : 'var(--muted)', active)}>
            <strong>{title}</strong>
            <span className="block font-mono text-[var(--muted)]">{meta}</span>
          </button>
        ))}
      </nav>

      {data.entries.length > 0 && (
        <div className="space-y-1">
          <div className="mb-2 flex flex-wrap items-baseline justify-between gap-1">
            <h3 className="font-semibold">Staging lanes</h3>
            <div className="flex gap-2 text-[var(--muted)]">
              {stages.map((s, i) => <span key={s}><b style={{ color: stageColors[i] }}>{i}</b> {s}</span>)}
            </div>
          </div>
          {data.entries.slice(firstEntry, firstEntry + pageSize).map(entry => (
            <button type="button" key={entry.region.id} aria-pressed={entry.region === selected}
              aria-label={`${entry.path}, stage ${entry.stage}, ${stages[entry.stage]}`}
              onClick={() => pick(entry.region)} style={painted(stageColors[entry.stage], entry.region === selected)}
              className="flex w-full items-center gap-2 rounded border px-2 py-1 text-left">
              <StageTrack stage={entry.stage} />
              <span className="min-w-0 flex-1 truncate font-mono" title={entry.path}>{entry.region.name}</span>
              <span className="font-mono text-[var(--muted)]">{entry.mode}</span>
            </button>
          ))}
          <Pager first={firstEntry} total={data.entries.length} jump={i => pick(data.entries[i].region)} />
        </div>
      )}

      {extensionRows.length > 0 && (
        <div className="space-y-1">
          <h3 className="font-semibold">Extension directory</h3>
          {extensionRows.slice(firstExt, firstExt + pageSize).map(row => (
            <button type="button" key={row.region.id} aria-pressed={row.region === selected}
              onClick={() => pick(row.region)} style={painted('var(--c4)', row.region === selected)}
              className="flex w-full items-center gap-2 rounded border px-2 py-1 text-left">
              <span className="min-w-0 flex-1 truncate font-mono" style={{ paddingLeft: Math.min(row.depth, 8) * 10 }}>
                {row.depth > 0 && <span aria-hidden="true" className="text-[var(--c4)]">└─ </span>}
                {row.region.name}
              </span>
              <span className="text-[var(--muted)]">{row.detail}</span>
            </button>
          ))}
          <Pager first={firstExt} total={extensionRows.length} jump={i => pick(extensionRows[i].region)} />
        </div>
      )}

      <section aria-label="Selected record" className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <header className="flex flex-wrap items-baseline justify-between gap-1">
          <strong className="break-all font-mono">{selected.name}</strong>
          <span className="font-mono text-[var(--muted)]">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
        </header>
        <p>{selected.summary}</p>
        <div className="grid grid-cols-2 gap-1">
          {selected.fields?.map(f => {
            const offset = f.offset;
            const length = f.length ?? 1;
            const active = offset !== undefined && byte >= offset && byte < offset + length;
            return (
              <button type="button" key={f.key} disabled={offset === undefined} aria-pressed={active}
                className="rounded border px-2 py-1 text-left" style={painted(regionColorVar(selected.colorIndex), active)}
                onClick={() => offset !== undefined && onSelect({
                  regionId: selected.id,
                  activeBytes: Array.from({ length: Math.min(64, length) }, (_, i) => offset + i),
                })}>
                <span className="block text-[var(--muted)]">{f.key}</span>
                <code className="break-all">{f.value || '∅'}</code>
              </button>
            );
          })}
        </div>
      </section>
    </section>
  );
}
