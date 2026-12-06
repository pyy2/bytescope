import type { ReactNode } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { regionColorVar } from '../../core/rangeIndex';
import { hex, type PeData } from './parser';

const headerChain = [
  ['dos', 'MZ'], ['pointer', 'e_lfanew'], ['stub', 'DOS stub'],
  ['signature', 'PE\\0\\0'], ['coff', 'COFF'], ['optional', 'Optional'],
];

export function Lens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as PeData;
  const regions = new Map(parsed.regions.map(r => [r.id, r]));
  const offset = selection.hoverByte ?? selection.activeBytes[0];
  const owner = parsed.regions.find(r => r.start <= offset && offset <= r.end);
  const current = selection.hoverByte === null ? regions.get(selection.regionId ?? '') ?? owner : owner;
  function select(r: ByteRegion, start = r.start, length = 1) {
    onSelect({ regionId: r.id, hoverByte: null, activeBytes: Array.from({ length }, (_, i) => start + i) });
  }
  function target(id: string, label: string, drawing: ReactNode, at?: number) {
    const r = regions.get(id);
    if (!r) return null;
    const active = r === current && (at === undefined || offset === at);
    return (
      <g key={label} role="button" tabIndex={0} aria-label={label} aria-pressed={active}
        className="cursor-pointer" onClick={() => select(r, at)}
        onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            select(r, at);
          }
        }}
        style={{ color: active ? 'var(--accent)' : regionColorVar(r.colorIndex) }}>
        <title>{label} · {hex(at ?? r.start)}</title>
        {drawing}
      </g>
    );
  }
  const tint = 'color-mix(in oklab, currentColor 18%, var(--surface))';
  const entry = regions.get(data.entryRegion ?? '');
  return (
    <section className="space-y-3 text-xs" style={{ color: 'var(--text)' }}>
      <h3 className="font-semibold">{parsed.summary}</h3>
      <div className="overflow-auto rounded border border-[var(--border)] bg-[var(--surface-2)]">
        <svg viewBox="0 0 600 112" className="block w-full min-w-[430px]" role="group" aria-label="PE header chain">
          {regions.has('signature') && <g fill="var(--muted)" stroke="var(--muted)">
            <path d="M150 50 V29 Q150 24 155 24 H345 Q350 24 350 29 V47" fill="none" />
            <path d="m346 42 4 6 4 -6" fill="none" />
            <text x="250" y="18" textAnchor="middle" stroke="none">file pointer → {hex(regions.get('signature')!.start)}</text>
          </g>}
          {headerChain.map(([id, label], i) => {
            const r = regions.get(id);
            if (!r) return null;
            const x = i * 100 + 4;
            return target(id, r.name, <>
              <rect x={x} y="50" width="92" height="36" rx="4" fill={tint} stroke="currentColor" />
              <text x={x + 46} y="73" textAnchor="middle" fill="var(--text)">{label}</text>
              <text x={x + 46} y="103" textAnchor="middle" fill="var(--muted)">{hex(r.start)}</text>
            </>);
          })}
        </svg>
      </div>
      {data.sections.length > 0 && <div className="overflow-auto rounded border border-[var(--border)]">
        <svg viewBox={`0 0 600 ${38 + data.sections.length * 76}`}
          className="block w-full min-w-[440px] bg-[var(--surface)]" role="group" aria-label="File to image section map">
          <g fill="var(--muted)" fontSize="12">
            <text x="10" y="22">Section table</text>
            <text x="148" y="22">File offset · raw bytes</text>
            <text x="390" y="22">Image RVA · virtual bytes</text>
          </g>
          {data.sections.map((s, i) => {
            const payload = regions.get(s.payload);
            const record = regions.get(s.record)!;
            const finding = parsed.diagnostics.find(d => d.start !== undefined && d.start >= record.start && d.start <= record.end);
            const virtual = s.virtualSize || s.rawSize;
            const scale = 190 / Math.max(s.rawSize, virtual, 1);
            const available = payload ? payload.end - payload.start + 1 : 0;
            const fileWidth = s.rawSize * scale;
            const mappedWidth = virtual * scale;
            const color = regionColorVar(payload?.colorIndex ?? 6);
            const selected = current?.id === s.record || current?.id === s.payload;
            return (
              <g key={s.record} transform={`translate(0 ${34 + i * 76})`}>
                <rect width="600" height="72" fill={selected ? 'color-mix(in oklab, var(--accent) 10%, var(--surface))' : 'var(--surface-2)'} />
                {target(s.record, s.name + ' section record', <>
                  <rect x="6" y="6" width="122" height="60" rx="4" fill={tint} stroke="currentColor" />
                  <text x="16" y="32" fill="var(--text)" fontWeight="600">{s.name}</text>
                  <text x="16" y="53" fill="var(--muted)">{s.permissions}</text>
                </>)}
                {finding && target(s.record, finding.message, <>
                  <path d="m114 12 10 17 h-20 z" fill="var(--c2)" />
                  <text x="114" y="26" textAnchor="middle" fill="var(--surface)" fontWeight="bold">!</text>
                </>, finding.start)}
                <path d="M338 46 H378 m-6 -4 6 4 -6 4" fill="none" stroke={color} />
                {payload ? target(s.payload, s.name + ' file bytes', <>
                  <rect x="140" y="6" width="198" height="60" fill="transparent" />
                  <text x="148" y="28" fill="var(--text)">{hex(s.raw)} · {s.rawSize} B</text>
                  <rect x="148" y="40" width={fileWidth} height="12" fill={tint} stroke="currentColor" />
                  <rect x="148" y="41" width={available * scale} height="10" fill="currentColor" />
                  {available < s.rawSize && <text x="148" y="66" fill="var(--muted)">{available} B present</text>}
                  {current === payload && offset >= payload.start && offset <= payload.end &&
                    <path d={`M${148 + (offset - s.raw) * scale} 37 v18`} stroke="var(--text)" strokeWidth="2" />}
                </>) : <text x="148" y="42" fill="var(--muted)">{s.rawSize ? 'Outside file mapping' : 'No raw bytes'}</text>}
                {target(s.record, s.name + ' virtual range', <>
                  <rect x="382" y="6" width="212" height="60" fill="transparent" />
                  <text x="390" y="28" fill="var(--text)">{hex(s.rva)} · {virtual} B</text>
                  <rect x="390" y="40" width={mappedWidth} height="12" fill={tint} stroke="currentColor" />
                  <rect x="390" y="41" width={Math.min(available, virtual) * scale} height="10" fill={color} />
                  {virtual > s.rawSize && <text x="390" y="66" fill="var(--muted)">{virtual - s.rawSize} B zero-fill</text>}
                </>, record.start + 12)}
                {s.payload === data.entryRegion && data.entryOffset !== undefined &&
                  target(s.payload, 'Entry point in ' + s.name,
                    <path d={`M${390 + (data.entryOffset - s.raw) * scale} 39 l-5 -7 h10 z`} fill="var(--accent)" />,
                    data.entryOffset)}
              </g>
            );
          })}
        </svg>
        <p className="px-2 pb-2 text-[var(--muted)]">Each row compares its file and image sizes. Solid bars show available file bytes.</p>
      </div>}
      {entry && data.entryOffset !== undefined && <button type="button" className="underline"
        onClick={() => select(entry, data.entryOffset)}>
        Entry point · RVA {hex(data.entryRva!)} → {entry.name} at file {hex(data.entryOffset)}
      </button>}
      {current && <aside className="rounded border border-[var(--border)] p-3">
        <strong>{current.name}</strong> <code>{hex(current.start)}–{hex(current.end)}</code>
        <p className="text-[var(--muted)]">{current.summary}</p>
        <div className="mt-2 grid grid-cols-1 gap-1 sm:grid-cols-2">
          {current.fields?.map(f => <button key={f.key} type="button"
            className="flex flex-wrap justify-between gap-x-2 rounded px-2 py-1 text-left"
            style={{ background: offset >= f.offset! && offset < f.offset! + f.length! ? tint : 'var(--surface-2)' }}
            onClick={() => select(current, f.offset, f.length)}>
            <span>{f.key}</span><code>{f.value}</code>
          </button>)}
        </div>
      </aside>}
    </section>
  );
}
