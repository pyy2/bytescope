import type { MouseEvent, ReactNode } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ZipData } from './parser';

function Target({ region, active, select, children, label, onClick }: {
  region: ByteRegion;
  label?: string;
  onClick?: (event: MouseEvent<SVGGElement>) => void;
  active: boolean;
  select: (r: ByteRegion) => void;
  children: ReactNode;
}) {
  return (
    <g role="button" tabIndex={0} aria-label={label ?? region.name} aria-pressed={active}
      style={{ cursor: 'pointer', color: regionColorVar(region.colorIndex) }}
      onClick={onClick ?? (() => select(region))}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select(region);
        }
      }}>
      <title>{label ?? `${region.name} · ${hexOffset(region.start)}–${hexOffset(region.end)}`}</title>
      {children}
    </g>
  );
}

export function ZipLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const members = (parsed.data as ZipData | undefined)?.members ?? [];
  const activeByte = selection.activeBytes[0];
  const selected = parsed.regions.find(r => r.id === selection.regionId) ??
    parsed.regions.find(r => r.start <= activeByte && activeByte <= r.end);
  const member = members.find(m => selected && [m.local, m.payload, m.directory, m.descriptor].includes(selected)) ?? members[0];
  const select = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start] });
  const width = 560;
  const x = (at: number) => 12 + width * at / Math.max(1, bytes.length);
  // Coalesce adjacent records into physical runs to keep large directories navigable.
  const runs: { first: ByteRegion; end: number; label: string }[] = [];
  for (const r of parsed.regions) {
    const label = r.category === 'index' ? 'Directory' : r.category === 'trailer' ? 'EOCD' :
      r.category === 'padding' ? r.name : 'Local records';
    const last = runs[runs.length - 1];
    if (last?.label === label && last.end + 1 === r.start) last.end = r.end;
    else runs.push({ first: r, end: r.end, label });
  }
  const focusRun = (run: typeof runs[number]) =>
    selected && selected.start >= run.first.start && selected.start <= run.end ? selected : run.first;
  const nodes = [
    { label: 'Directory entry', record: member?.directory },
    { label: 'Local header', record: member?.local },
    { label: 'Payload', record: member?.payload },
    { label: 'Descriptor', record: member?.descriptor },
  ];
  const total = Math.max(member?.packed ?? 0, member?.expanded ?? 0, 1);
  return (
    <section className="space-y-3 text-xs" style={{ color: 'var(--text)' }} aria-label="ZIP archive layout">
      <header className="flex items-baseline justify-between gap-2">
        <strong>Archive layout</strong>
        <span className="font-mono text-[var(--muted)]">{parsed.summary}</span>
      </header>
      <svg viewBox="0 0 584 76" width="100%" aria-label="Physical byte offsets">
        <rect x="12" y="26" width={width} height="25" rx="3" fill="var(--surface-2)" />
        {runs.map(run => {
          const r = focusRun(run);
          const start = x(run.first.start);
          const span = x(run.end + 1) - start;
          return (
            <Target key={run.first.id} region={r} active={selected === r} select={select}
              label={`${run.label} · ${hexOffset(run.first.start)}–${hexOffset(run.end)}`}
              onClick={event => {
                const box = event.currentTarget.getBoundingClientRect();
                if (!box.width) return select(r);
                const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
                const at = Math.min(run.end, run.first.start + Math.floor(fraction * (run.end + 1 - run.first.start)));
                const hit = findRegionAtOffset(parsed.regions, at);
                if (hit) onSelect({ regionId: hit.id, activeBytes: [at] });
              }}>
              <rect x={start} y="26" width={span} height="25"
                fill="color-mix(in oklab, currentColor 28%, var(--surface))" stroke="currentColor" />
              {span > run.label.length * 6.6 + 8 &&
                <text x={start + span / 2} y="43" textAnchor="middle" fill="var(--text)">{run.label}</text>}
            </Target>
          );
        })}
        {selected && (
          <g pointerEvents="none" fill="var(--accent)">
            <rect x={x(selected.start)} y="51" width={Math.max(1, x(selected.end + 1) - x(selected.start))} height="3" />
            <path d={`M ${x(activeByte >= selected.start && activeByte <= selected.end ? activeByte : selected.start)} 25 l -4 -7 h 8 Z`} />
          </g>
        )}
        <g fill="var(--muted)" fontFamily="monospace">
          <text x="12" y="70">0</text>
          <text x="572" y="70" textAnchor="end">{bytes.length ? hexOffset(bytes.length - 1) : 'empty'}</text>
        </g>
      </svg>
      {selected && <p className="font-mono break-all">{selected.name} · {hexOffset(selected.start)}–{hexOffset(selected.end)}</p>}
      {member && (
        <>
          <label className="flex items-center gap-2">
            Member
            <select className="min-w-0 flex-1 rounded border p-1.5"
              style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}
              value={members.indexOf(member)} onChange={event => {
                const next = members[Number(event.target.value)];
                const record = next.directory ?? next.local;
                if (record) select(record);
              }}>
              {members.map((m, i) => <option key={i} value={i}>{m.name || '(unnamed)'}</option>)}
            </select>
          </label>
          <svg viewBox="0 0 584 127" width="100%" aria-label="Selected member record links">
            {nodes.map(({ label, record }, i) => {
              const left = 3 + i * 147;
              if (!record) return (
                <g key={label} fill="var(--muted)" textAnchor="middle">
                  <rect x={left} y="14" width="134" height="48" rx="5" stroke="var(--border)" strokeDasharray="3 3" fill="var(--surface)" />
                  <text x={left + 67} y="43">{label} —</text>
                </g>
              );
              const active = record === selected;
              return (
                <Target key={label} region={record} active={active} select={select}>
                  {i > 0 && nodes[i - 1].record && <path d={`M ${left - 12} 38 h 9 m -4 -3 l 4 3 -4 3`}
                    fill="none" stroke="var(--muted)" />}
                  <rect x={left} y="14" width="134" height="48" rx="5" strokeWidth={active ? 2.5 : 1}
                    stroke={active ? 'var(--accent)' : 'currentColor'} fill="color-mix(in oklab, currentColor 16%, var(--surface))" />
                  <text x={left + 67} y="35" textAnchor="middle" fontWeight="600" fill="var(--text)">{label}</text>
                  <text x={left + 67} y="52" textAnchor="middle" fontFamily="monospace" fill="var(--muted)">{hexOffset(record.start)}</text>
                </Target>
              );
            })}
            {member.sizesKnown && (['packed', 'expanded'] as const).map((key, i) => (
              <g key={key} transform={`translate(4 ${81 + 23 * i})`}>
                <text y="9" fill="var(--muted)">{i ? 'Declared output' : member.method}</text>
                <rect x="106" width="356" height="9" rx="3" fill="var(--surface-2)" />
                <rect x="106" width={356 * member[key] / total} height="9" rx="3" fill={i ? 'var(--c4)' : 'var(--c3)'} />
                <text x="574" y="9" textAnchor="end" fill="var(--text)" fontFamily="monospace">{formatByteSize(member[key])}</text>
              </g>
            ))}
          </svg>
          {member.sizesKnown && member.expanded > 0 && (
            <p className="text-[var(--muted)]">Declared expansion · {member.packed
              ? (member.expanded / member.packed).toLocaleString(undefined, { maximumFractionDigits: 1 })
              : '∞'}×</p>
          )}
        </>
      )}
    </section>
  );
}
