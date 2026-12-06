import { useMemo, type KeyboardEvent } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { findRegionAtOffset, flattenRegions, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { DexData, DexField } from './parser';

const ink = 'var(--text)';
const muted = 'var(--muted)';
const accent = 'var(--accent)';
const tint = (color: string) => `color-mix(in oklab, ${color} 15%, var(--surface))`;
const shorten = (value: string, limit: number) => value.length > limit ? value.slice(0, limit - 1) + '…' : value;
const contains = (r: ByteRegion, at?: number) => at !== undefined && at >= r.start && at <= r.end;

function action(label: string, pressed: boolean, choose: () => void) {
  return {
    role: 'button', tabIndex: 0, 'aria-label': label, 'aria-pressed': pressed,
    style: { cursor: 'pointer' }, onClick: choose,
    onKeyDown(event: KeyboardEvent<SVGGElement>) {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        choose();
      }
    },
  };
}

export function DexLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const regions = useMemo(() => flattenRegions(parsed.regions), [parsed]);
  const byId = useMemo(() => new Map(regions.map(r => [r.id, r])), [regions]);
  const header = byId.get('header');
  const data = parsed.data as DexData;
  if (!header?.fields) return <p>{parsed.diagnostics[0]?.message}</p>;
  const at = selection.activeBytes[0] ?? selection.hoverByte ?? undefined;
  const selected = (at !== undefined && findRegionAtOffset(regions, at)) || byId.get(selection.regionId ?? '');
  const selectedField = header.fields.find(f => at !== undefined && at >= f.offset! && at < f.offset! + f.length!);
  const linksToSelected = (r: ByteRegion) =>
    selected && r.fields?.some(f => (f as DexField).target === selected.id);
  const pool = data.pools.find(r => contains(r, selected?.start) || r.children?.some(linksToSelected))
    ?? data.pools.at(-1);
  const entries = pool?.children ?? [];
  const inspectingPool = pool && contains(pool, at ?? selected?.start);
  const entry = inspectingPool ? entries.find(r => contains(r, at ?? selected?.start))
    : entries.find(linksToSelected) ?? entries[0];
  const record = selected?.category === 'payload' && selected.fields ? selected : entry;
  function jump(r: ByteRegion, start = r.start, length = 1) {
    onSelect({ regionId: r.id, activeBytes: Array.from({ length: Math.min(length, 32) }, (_, i) => start + i) });
  }

  return <section className="space-y-3 text-xs text-[var(--text)]">
    <h3 className="font-semibold">DEX header <span className="float-right font-mono font-normal text-[var(--muted)]">
      112 B · {header.summary}
    </span></h3>
    <svg viewBox="0 0 548 154" className="w-full font-mono" aria-label="DEX header byte fields">
      {header.fields.map(f => {
        const offset = f.offset!;
        const first = offset < 32;
        const x = first ? offset * 17 : ((offset - 32) % 16) * 34;
        const y = first ? 0 : 26 + Math.floor((offset - 32) / 16) * 26;
        const width = first ? f.length! * 17 : 136;
        const hot = selectedField === f;
        return <g key={offset} transform={`translate(${x + 1} ${y + 1})`}
          {...action(f.key + ' at ' + hexOffset(offset), hot, () => jump(header, offset, f.length))}>
          <title>{hexOffset(offset)} · {f.key} = {f.value}</title>
          <rect width={width - 3} height="22" rx="3" fill={tint(first ? 'var(--c4)' : 'var(--c1)')}
            stroke={hot ? accent : 'var(--border)'} strokeWidth={hot ? 2 : 1} />
          <text x="6" y="15" fontSize="11" fill={ink}>{f.key.replace('Class definitions', 'Class defs')}</text>
        </g>;
      })}
    </svg>
    {selectedField && <div className="break-all font-mono">{hexOffset(selectedField.offset!)} · {selectedField.key} = {selectedField.value}</div>}
    <svg viewBox="0 0 548 54" className="w-full font-mono" aria-label="Checksum coverage in the declared DEX file">
      {data.checks.map((c, i) => {
        const x = 84 + 328 * c.from / Math.max(112, data.extent);
        const status = c.computed === undefined ? 'Incomplete' : c.computed === c.stored ? 'Match' : 'Mismatch';
        return <g key={c.name} transform={`translate(0 ${i * 26})`}
          {...action(c.name + ' coverage', selectedField?.offset === c.offset, () => jump(header, c.offset, c.from - c.offset))}>
          <title>{c.name} from {hexOffset(c.from)} · stored {c.stored} · computed {c.computed ?? 'unavailable'}</title>
          <text x="1" y="17" fill={ink}>{c.name}</text>
          <rect x="84" y="4" width="328" height="16" rx="3" fill="var(--surface-2)" />
          <rect x={x} y="4" width={412 - x} height="16" rx="3" fill={tint('var(--c4)')} stroke="var(--c4)" />
          <text x={x + 5} y="16" fill={ink} fontSize="10">+{c.from} through file end</text>
          <text x="425" y="17" fill={status === 'Mismatch' ? 'var(--c5)' : ink}>{status}</text>
        </g>;
      })}
    </svg>
    <h3 className="font-semibold">Identifier pools</h3>
    <svg viewBox="0 0 548 106" className="w-full" aria-label="Identifier pool directory and file offsets">
      {parsed.regions.map(r => {
        const x = 1 + 542 * r.start / bytes.length;
        const width = 542 * (r.end - r.start + 1) / bytes.length;
        return <g key={r.id} {...action(r.name + ' file range', contains(r, at), () => jump(r))}>
          <title>{r.name} · {hexOffset(r.start)}–{hexOffset(r.end)}</title>
          <rect x={x} y="77" width={width} height="11" fill={regionColorVar(r.colorIndex)} />
        </g>;
      })}
      <text x="1" y="103" fill={muted} fontSize="11">0x0000</text>
      <text x="543" y="103" textAnchor="end" fill={muted} fontSize="11">{hexOffset(bytes.length - 1)}</text>
      {['String', 'Type', 'Proto', 'Field', 'Method'].map((name, i) => {
        const r = byId.get('section-' + i);
        const count = header.fields?.find(f => f.offset === 56 + i * 8)?.value;
        const color = regionColorVar(i + 2);
        const hot = !!r && pool === r;
        const center = r ? 542 * (r.start + r.end + 1) / (2 * bytes.length) - i * 110 : 0;
        return <g key={name} transform={`translate(${i * 110 + 1} 2)`}
          {...(r && action(name + ' pool', hot, () => jump(r.children?.[0] ?? r)))}>
          <rect width="102" height="48" rx="5" fill={tint(color)} stroke={hot ? accent : 'var(--border)'} strokeWidth={hot ? 2 : 1} />
          <rect x="5" y="7" width="3" height="33" fill={color} />
          {r && <path d={`M51 49 C51 64 ${center} 63 ${center} 75`}
            fill="none" stroke={color} strokeWidth={hot ? 2.5 : 1} />}
          <text x="14" y="21" fill={ink} fontSize="14">{name}</text>
          <text x="14" y="38" fill={muted} fontSize="12">{count} IDs</text>
        </g>;
      })}
    </svg>
    {pool && <label className="flex items-center gap-2">{pool.name}
      <select className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface-2)] p-1"
        value={entry?.id ?? ''} onChange={e => jump(byId.get(e.target.value)!)}>
        {!entry && <option value="" disabled>Selected ID is outside the record preview</option>}
        {entries.map((r, i) => <option key={r.id} value={r.id}>{i} · {shorten(r.summary || '""', 64)}</option>)}
      </select>
    </label>}
    {record?.fields && <div className="rounded border border-[var(--border)] p-2">
      <div className="font-mono text-[var(--muted)]">{record.name} · {hexOffset(record.start)}–{hexOffset(record.end)}</div>
      <div className="my-1 break-all font-semibold">{shorten(record.summary || '""', 160)}</div>
      <div className="max-h-64 overflow-auto">
        <svg viewBox={`0 0 540 ${record.fields.length * 32}`} className="w-full font-mono" aria-label="Record reference paths">
          {(record.fields as DexField[]).map((f, i) => {
            const dest = byId.get(f.target ?? '');
            const hot = at !== undefined && at >= f.offset! && at < f.offset! + f.length!;
            return <g key={f.offset} transform={`translate(0 ${i * 32 + 2})`}>
              <g {...action(f.key + ' source bytes', hot, () => jump(record, f.offset, f.length))}>
                <title>{f.key} at {hexOffset(f.offset!)} · {f.length} bytes</title>
                <rect x="1" y="1" width="169" height="25" rx="4" fill={tint(regionColorVar(record.colorIndex))}
                  stroke={hot ? accent : 'var(--border)'} />
                <text x="7" y="18" fontSize="12" fill={ink}>{f.key}</text>
              </g>
              {dest && <path d="M171 14 H207 m-5 -4 l5 4 -5 4" fill="none" stroke={regionColorVar(dest.colorIndex)} />}
              <g {...(dest && action('Follow ' + f.key + ' to ' + dest.name, false, () => jump(dest)))}>
                <title>{dest ? dest.name + ' · ' + dest.summary : f.value}</title>
                <rect x="211" y="1" width="327" height="25" rx="4" fill={dest ? tint(regionColorVar(dest.colorIndex)) : 'var(--surface-2)'} />
                <text x="218" y="18" fontSize="12" fill={ink}>{shorten(dest ? dest.name + ' · ' + dest.summary : f.value, 42)}</text>
              </g>
            </g>;
          })}
        </svg>
      </div>
    </div>}
  </section>;
}
