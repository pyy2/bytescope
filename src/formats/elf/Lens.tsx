import { useState, type ReactNode } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { hex, type ElfData, type ElfMapping } from './parser';

function Target({ label, active, select, children }: {
  label: string; active: boolean; select: () => void; children: ReactNode;
}) {
  return (
    <g role="button" aria-label={label} aria-pressed={active} tabIndex={0}
      className="cursor-pointer focus-visible:outline-[var(--accent)]"
      onClick={select} onKeyDown={event => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          select();
        }
      }}>
      <title>{label}</title>
      {children}
    </g>
  );
}

export function ElfLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const [virtual, setVirtual] = useState(false);
  const data = parsed.data as ElfData | undefined;
  const header = parsed.regions[0];
  if (!data) return <p className="text-xs">{parsed.diagnostics[0]?.message || parsed.summary}</p>;

  const rows = data.mappings;
  const contains = (region: ByteRegion | undefined, byte: number | null | undefined) =>
    region && byte != null && region.start <= byte && byte <= region.end;
  function payloadAt(offset: number | undefined) {
    let best: ElfMapping | undefined;
    for (const row of rows) {
      if (contains(row.payload, offset) && (!best || row.fileSize < best.fileSize)) best = row;
    }
    return best;
  }
  const byte = selection.activeBytes[0];
  const selected = rows.find(row => row.record.id === selection.regionId ||
    selection.regionId?.startsWith(row.record.id + '-')) ??
    (!selection.regionId ? rows.find(row => contains(row.record, byte)) ??
      payloadAt(byte) : undefined);
  const pageSize = 12;
  const page = selected ? Math.floor(rows.indexOf(selected) / pageSize) : 0;
  const visible = rows.slice(page * pageSize, (page + 1) * pageSize);
  const memory = rows.filter(row => row.memorySize > 0n);
  const low = virtual && memory.length
    ? memory.reduce((min, row) => row.address < min ? row.address : min, memory[0].address) : 0n;
  const high = virtual ? memory.reduce((max, row) => {
    const end = row.address + row.memorySize;
    return end > max ? end : max;
  }, low + 1n) : BigInt(bytes.length);
  const left = 152, width = 392, right = left + width;
  const x = (address: bigint) => left + Number((address - low) * BigInt(width * 100) / (high - low)) / 100;
  const pick = (region: ByteRegion, at = region.start) => onSelect({ regionId: region.id, activeBytes: [at] });
  const entry = virtual ? data.entry : data.entryOffset === undefined ? undefined : BigInt(data.entryOffset);
  const entryTarget = payloadAt(data.entryOffset)?.payload;
  const changePage = (next: number) => pick(rows[next * pageSize].record);
  const symbolChildren = selected?.payload?.children;
  function bar(row: ElfMapping) {
    const { record, payload, address, memorySize } = row;
    const start = virtual ? address : BigInt(payload?.start ?? 0);
    const size = virtual ? memorySize : BigInt(payload ? payload.end - payload.start + 1 : 0);
    if (!size) return <text x={left + 6} y={17} fill="var(--muted)">{virtual ? 'No virtual range' : 'No file bytes'}</text>;
    const color = `var(--c${record.colorIndex})`;
    const pos = x(start);
    const target = payload ?? record;
    const active = target.id === selection.regionId;
    const backed = row.fileSize < size ? row.fileSize : size;
    const split = x(start + backed);
    const cursor = selected === row && contains(payload, byte) ? BigInt(byte) - row.offset : -1n;
    return (
      <>
        {backed > 0n && <Target label={record.name + ' ' + hex(start) + '–' + hex(start + backed - 1n)} active={active} select={() => pick(target)}>
          <rect x={pos} y={8} width={Math.max(3, split - pos)} height={12} rx={2}
            fill={`color-mix(in oklab, ${color} 58%, var(--surface))`} stroke={active ? 'var(--accent)' : color} />
        </Target>}
        {virtual && backed < size && (
          <Target label={record.name + ' zero-fill · ' + (size - backed) + ' bytes'} active={record.id === selection.regionId}
            select={() => pick(record, record.start + (record.id.startsWith('ph-') ? 40 : 32))}>
            <rect x={split} y={8} width={Math.max(3, x(start + size) - split)} height={12}
              fill="var(--surface-2)" stroke={color} strokeDasharray="3 2" />
          </Target>
        )}
        {cursor >= 0n && cursor < backed && (
          <circle cx={x(start + cursor)} cy={14} r={3} fill="var(--text)" pointerEvents="none">
            <title>Selected file byte {hex(byte)}</title>
          </circle>
        )}
      </>
    );
  }

  return (
    <section className="space-y-2 text-xs" style={{ color: 'var(--text)' }}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-semibold">ELF load map</h3>
        <div className="flex gap-1">
          {['File offsets', 'Virtual addresses'].map((label, i) => (
            <button key={label} type="button" aria-pressed={virtual === Boolean(i)}
              className="rounded border border-[var(--border)] px-2 py-1"
              style={{ background: virtual === Boolean(i) ? 'color-mix(in oklab, var(--accent) 22%, var(--surface))' : 'var(--surface)' }}
              onClick={() => setVirtual(Boolean(i))}>{label}</button>
          ))}
        </div>
      </div>
      <div className="flex flex-wrap gap-x-4 font-mono">
        <button type="button" aria-label="Inspect ELF header" aria-pressed={selection.regionId === header.id}
          className="aria-pressed:underline" onClick={() => pick(header)}>{parsed.summary}</button>
        {data.entry !== 0n && <button type="button" onClick={() => pick(entryTarget ?? header, data.entryOffset ?? 24)}>
          ◆ Entry {hex(data.entry)}
        </button>}
      </div>
      <div className="overflow-x-auto rounded border border-[var(--border)] bg-[var(--surface-2)]">
        <svg role="group" aria-label="ELF address map" viewBox={`0 0 560 ${46 + visible.length * 30}`}
          className="block w-full min-w-[360px] font-mono" fontSize={11} fill="var(--text)">
          <text x={10} y={18}>Table record</text>
          <text x={left} y={18}>{hex(low)}</text>
          <text x={right} y={18} textAnchor="end">{hex(high - 1n)}</text>
          {[0, 1, 2, 3, 4].map(tick => (
            <line key={tick} x1={left + tick * width / 4} x2={left + tick * width / 4}
              y1={25} y2={36 + visible.length * 30} stroke="var(--border)" />
          ))}
          {visible.map((row, i) => {
            const { record } = row;
            const hot = selected === row;
            const hover = contains(record, selection.hoverByte) || contains(row.payload, selection.hoverByte);
            return (
              <g key={record.id} transform={`translate(0,${34 + i * 30})`}>
                <rect x={2} width={554} height={28} rx={3} fill={hot || hover
                  ? 'color-mix(in oklab, var(--accent) 14%, var(--surface))' : 'transparent'} />
                <Target label={'Inspect ' + record.name + ' header at ' + hex(record.start)}
                  active={record.id === selection.regionId} select={() => pick(record)}>
                  <rect x={4} width={143} height={28} fill="transparent" />
                  <text x={10} y={12} fontWeight={hot ? 700 : 500}>{record.name.slice(0, 20)}</text>
                  <text x={10} y={25} fontSize={10} fill="var(--muted)">{hex(record.start)} · {row.flags || '—'}</text>
                </Target>
                {bar(row)}
                {!virtual && <Target label={'File location of ' + record.name + ' header'} active={record.id === selection.regionId}
                  select={() => pick(record)}>
                  <path d={`M ${x(BigInt(record.start))} 20 l -4 7 h 8 Z`} fill="var(--muted)" />
                </Target>}
              </g>
            );
          })}
          {entry !== undefined && data.entry !== 0n && entry >= low && entry < high && (
            <g pointerEvents="none" fill="var(--accent)">
              <path d={`M ${x(entry) - 4} 24 h 8 l -4 6 Z`} />
              <line x1={x(entry)} x2={x(entry)} y1={30} y2={35 + visible.length * 30}
                stroke="var(--accent)" strokeDasharray="2 3" />
            </g>
          )}
        </svg>
      </div>
      {!virtual && <p className="text-[var(--muted)]">Triangles mark table records. Bars span their file contents.</p>}
      {virtual && memory.some(row => row.memorySize > row.fileSize) && <p>Dashed ranges are zero-filled in memory.</p>}
      {rows.length > pageSize && <nav aria-label="Map pages" className="flex justify-between">
        <button disabled={!page} onClick={() => changePage(page - 1)}>Previous</button>
        <span>{page + 1} / {Math.ceil(rows.length / pageSize)}</span>
        <button disabled={(page + 1) * pageSize >= rows.length} onClick={() => changePage(page + 1)}>Next</button>
      </nav>}
      {selected && <div className="font-mono">
        <strong>{selected.record.name}</strong> · {selected.record.summary}
        <p className="text-[var(--muted)]">
          {selected.payload && `File ${hex(selected.payload.start)}–${hex(selected.payload.end)}`}
          {selected.payload && selected.memorySize > 0n && ' → '}
          {selected.memorySize > 0n && `VA ${hex(selected.address)}–${hex(selected.address + selected.memorySize - 1n)}`}
        </p>
      </div>}
      {symbolChildren?.length ? <label className="flex items-center gap-2">Symbol
        <select className="bg-[var(--surface)]" value={selection.regionId ?? ''}
          onChange={event => {
            const symbol = symbolChildren.find(child => child.id === event.target.value);
            if (symbol) pick(symbol);
          }}>
          <option value="">Select symbol</option>
          {symbolChildren.map(child => <option key={child.id} value={child.id}>{child.name} · {child.summary}</option>)}
        </select>
      </label> : null}
    </section>
  );
}
