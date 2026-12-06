import { useMemo, type ReactNode } from 'react';
import { findRegionAtOffset, flattenRegions, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { PdfData } from './parser';

function Hit({ label, action, children }: { label: string; action: () => void; children: ReactNode }) {
  return (
    <g role="button" tabIndex={0} aria-label={label} style={{ cursor: 'pointer' }} onClick={action}
      onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          action();
        }
      }}>
      <title>{label}</title>
      {children}
    </g>
  );
}

const lanes = ['Envelope', 'Objects', 'Streams', 'Index', 'Findings'];
function lane(r: ByteRegion) {
  if (r.category === 'metadata') return 1;
  if (r.category === 'payload') return 2;
  if (r.category === 'index') return 3;
  return 0;
}

export function PdfLens({ parsed, selection, onSelect, bytes }: LensProps) {
  const { entries, revisions } = parsed.data as PdfData;
  const flat = useMemo(() => flattenRegions(parsed.regions), [parsed]);
  const byte = selection.activeBytes[0] ?? selection.hoverByte;
  const selected = flat.find(r => r.id === selection.regionId)
    ?? (byte == null ? undefined : findRegionAtOffset(flat, byte));
  const focus = byte != null && (!selected || (selected.start <= byte && byte <= selected.end)) ? byte : selected?.start;
  const select = (r: ByteRegion | null, pos = r?.start) =>
    onSelect({ regionId: r?.id ?? null, activeBytes: pos == null ? [] : [pos], hoverByte: pos ?? null });
  const match = entries.findIndex(e =>
    e.region.id === selected?.id || (focus != null && ((e.start <= focus && focus <= e.end)
      || (e.target && e.target.start <= focus && focus <= e.target.end))));
  const index = match >= 0 ? match : Math.max(0, entries.findIndex(e => e.target));
  const row = entries[index];
  const x = (pos: number) => 88 + 494 * pos / Math.max(1, bytes.length);
  const y = (i: number) => 23 + i * 23;
  const tint = (c: string) => `color-mix(in oklab, ${c} 17%, var(--surface))`;
  const muted = 'var(--muted)';
  const accent = 'var(--accent)';
  const ink = 'var(--text)';
  const stream = selected?.category === 'payload' ? selected : selected?.category === 'metadata'
    ? parsed.regions.find(r => r.category === 'payload' && r.start >= selected.start && r.end <= selected.end) : undefined;
  const preview = stream?.fields?.find(f => f.key === 'Preview');
  const finding = parsed.diagnostics.find(d => focus != null && d.start != null && d.start <= focus && focus <= (d.end ?? d.start));

  return (
    <div className="space-y-3 text-xs" style={{ color: ink }}>
      <header className="flex items-baseline justify-between">
        <strong>Document byte map</strong>
        <span style={{ color: muted }}>{revisions.length} revision{revisions.length === 1 ? '' : 's'}</span>
      </header>
      <svg viewBox="0 0 600 140" width="100%" aria-label="Physical byte offsets by structure and forensic finding">
        <g fill={muted} fontSize="10" fontFamily="monospace">
          <text x="88" y="11">0</text>
          <text x="582" y="11" textAnchor="end">{bytes.length} B</text>
          {lanes.map((label, i) => (
            <g key={label}>
              <text x="2" y={y(i) + 9}>{label}</text>
              <line x1="88" x2="582" y1={y(i) + 6} y2={y(i) + 6} stroke="var(--border)" />
            </g>
          ))}
        </g>
        {parsed.regions.map(r => {
          const color = regionColorVar(r.colorIndex);
          return (
            <Hit key={r.id} label={`${r.name} · ${hexOffset(r.start)}–${hexOffset(r.end)}`} action={() => select(r)}>
              <rect x={x(r.start)} y={y(lane(r))} width={Math.max(2, x(r.end + 1) - x(r.start))} height="13"
                rx="2" fill={color} stroke={selected?.id === r.id ? ink : 'var(--surface)'} />
            </Hit>
          );
        })}
        {parsed.diagnostics.map((d, i) => {
          if (d.start == null) return null;
          const pos = d.start;
          return (
            <Hit key={i} label={d.message} action={() => select(findRegionAtOffset(flat, pos), pos)}>
              <path d={`M ${x(pos)} 114 l 6 7 -6 7 -6 -7 Z`} fill="var(--c8)" stroke={finding === d ? ink : 'var(--surface)'} />
            </Hit>
          );
        })}
        {focus != null && <line x1={x(focus)} x2={x(focus)} y1="16" y2="131" stroke={ink} strokeDasharray="2 3" pointerEvents="none" />}
      </svg>

      {row && (
        <section className="space-y-2 border-t pt-3" style={{ borderColor: 'var(--border)' }}>
          <div className="flex items-center justify-between">
            <strong>Cross-reference lookup</strong>
            <div className="flex items-center gap-2">
              <button type="button" aria-label="Previous xref entry" disabled={!index}
                className="px-2 disabled:opacity-30" onClick={() => select(entries[index - 1].region)}>←</button>
              <span className="font-mono">{index + 1} / {entries.length}</span>
              <button type="button" aria-label="Next xref entry" disabled={index + 1 === entries.length}
                className="px-2 disabled:opacity-30" onClick={() => select(entries[index + 1].region)}>→</button>
            </div>
          </div>
          <svg viewBox="0 0 600 72" width="100%" fontFamily="monospace" fontSize="13" aria-label="Xref row to object lookup">
            <Hit label={`Select xref entry ${row.number}`} action={() => select(row.region)}>
              <rect x="2" y="4" width="175" height="60" rx="5" fill={tint('var(--c3)')}
                stroke={selected?.id === row.region.id ? accent : 'var(--c3)'} />
              <text x="13" y="29" fill={ink}>Entry {row.number}</text>
              <text x="13" y="49" fill={muted}>{row.used ? 'In use' : 'Free'} · gen {row.gen}</text>
            </Hit>
            <path d="M178 36 H372 m-7 -5 7 5 -7 5" fill="none" stroke={muted} />
            <text x="275" y="29" textAnchor="middle" fill={muted}>{row.used ? hexOffset(row.offset) : 'Free list'}</text>
            {row.target ? (
              <Hit label={`Select ${row.target.name} at ${row.offset}`} action={() => select(row.target!)}>
                <rect x="374" y="4" width="224" height="60" rx="5" fill={tint('var(--c2)')}
                  stroke={selected?.id === row.target.id ? accent : 'var(--c2)'} />
                <text x="386" y="29" fill={ink}>{row.target.name}</text>
                <text x="386" y="49" fill={muted}>{row.target.summary.slice(0, 23)}</text>
              </Hit>
            ) : <text x="385" y="41" fill={ink}>{row.used ? 'Unresolved target' : row.offset ? `Next free: ${row.offset}` : 'End of free list'}</text>}
          </svg>
        </section>
      )}
      {selected && (
        <div className="rounded border p-2" style={{ background: 'var(--surface-2)', borderColor: 'var(--border)' }}>
          <strong>{selected.name}</strong> <code>{hexOffset(selected.start)}–{hexOffset(selected.end)}</code>
          <p style={{ color: muted }}>{finding?.message ?? selected.summary}</p>
          {stream && stream !== selected && <button type="button" className="mt-1 underline" onClick={() => select(stream)}>
            Inspect stream · {stream.summary}
          </button>}
          {preview && <pre className="mt-1 whitespace-pre-wrap break-all">{preview.value}</pre>}
        </div>
      )}
    </div>
  );
}
