import { useMemo } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';

export function GitPackLens({ parsed, selection, onSelect, bytes }: LensProps) {
  const regions = parsed.regions;
  const rows = useMemo(() => {
    const groups: ByteRegion[][] = [];
    for (const region of regions) {
      if (region.id.endsWith('-base') || region.id.endsWith('-stream')) groups[groups.length - 1].push(region);
      else groups.push([region]);
    }
    return groups;
  }, [regions]);
  if (!rows.length) return <p>No pack bytes to inspect.</p>;

  const offset = selection.activeBytes[0];
  const selected = regions.find(r => r.id === selection.regionId && offset >= r.start && offset <= r.end)
    ?? regions.find(r => offset >= r.start && offset <= r.end)
    ?? regions.find(r => r.id === selection.regionId)
    ?? regions[0];
  const rowIndex = rows.findIndex(parts => parts.includes(selected));
  const pageSize = 10;
  const first = Math.floor(rowIndex / pageSize) * pageSize;
  const pick = (r: ByteRegion) => onSelect({ regionId: r.id, activeBytes: [r.start] });
  const baseOffset = rows[rowIndex].find(r => r.id.endsWith('-base'))?.fields?.[0]?.value;
  const base = baseOffset === undefined ? undefined : regions.find(r =>
    r.category === 'metadata' && r.start === Number(baseOffset));
  const problem = parsed.diagnostics.find(d => d.start !== undefined && d.start <= selected.end &&
    (d.end ?? d.start) >= selected.start);

  return (
    <section className="space-y-3 text-xs" style={{ color: 'var(--text)' }}>
      <header className="flex items-baseline justify-between gap-3">
        <strong>Pack layout</strong>
        <span className="font-mono text-[var(--muted)]">{parsed.summary}</span>
      </header>

      <div className="space-y-1">
        {rows.slice(first, first + pageSize).map(parts => (
          <div key={parts[0].id} className="flex items-stretch gap-1">
            <span className="self-center font-mono text-[var(--muted)]">{hexOffset(parts[0].start)}</span>
            {parts.map(r => {
              const color = regionColorVar(r.colorIndex);
              const hot = selected.id === r.id;
              return (
                <button key={r.id} type="button" onClick={() => pick(r)} aria-pressed={hot}
                  className="min-w-0 rounded border px-2 py-1.5 text-left"
                  style={{
                    flex: r.category === 'payload' ? 2 : 1,
                    borderColor: hot ? 'var(--accent)' : 'var(--border)',
                    background: `color-mix(in oklab, ${color} ${hot ? 28 : 10}%, var(--surface))`,
                  }}>
                  <strong>{r.category === 'payload' ? 'zlib' : r.name}</strong>
                  <span className="ml-2 font-mono">{r.end - r.start + 1} B</span>
                </button>
              );
            })}
          </div>
        ))}
      </div>
      {rows.length > pageSize && (
        <nav className="flex justify-between">
          <button disabled={!first} onClick={() => pick(rows[first - pageSize][0])}>Previous</button>
          <span>Rows {first + 1}–{Math.min(first + pageSize, rows.length)} of {rows.length}</span>
          <button disabled={first + pageSize >= rows.length} onClick={() => pick(rows[first + pageSize][0])}>Next</button>
        </nav>
      )}
      <div className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface-2)] p-3">
        <div className="flex justify-between gap-2">
          <strong>{selected.name}</strong>
          <span className="font-mono">{hexOffset(selected.start)}–{hexOffset(selected.end)}</span>
        </div>
        <p className="break-all">{selected.summary}</p>
        {selected.category === 'metadata' && (
          <div className="flex flex-wrap gap-2 font-mono">
            {Array.from(bytes.subarray(selected.start, selected.end + 1), (byte, i) => (
              <button key={i} type="button" title={hexOffset(selected.start + i)}
                onClick={() => onSelect({ regionId: selected.id, activeBytes: [selected.start + i] })}
                className="rounded border px-2 py-1"
                style={{ borderColor: selected.start + i === offset ? 'var(--accent)' : 'var(--border)' }}>
                <span style={{ color: 'var(--c6)' }}>{byte >> 7}</span>
                {i === 0 && <span style={{ color: 'var(--c3)' }}>{((byte >> 4) & 7).toString(2).padStart(3, '0')}</span>}
                {(byte & (i === 0 ? 15 : 127)).toString(2).padStart(i === 0 ? 4 : 7, '0')}
              </button>
            ))}
            <span className="self-center"><span style={{ color: 'var(--c6)' }}>Continue</span> · <span style={{ color: 'var(--c3)' }}>Type</span> · Size</span>
          </div>
        )}
        {selected.fields?.filter(f => f.key !== 'SHA-1').map(f => (
          <div key={f.key} className="flex justify-between"><span>{f.key}</span><code>{f.value}</code></div>
        ))}
        {base && <button type="button" className="text-[var(--accent)] underline" onClick={() => pick(base)}>↶ Inspect base {base.name}</button>}
        {problem && <p className="font-semibold">{problem.message}</p>}
      </div>
    </section>
  );
}
