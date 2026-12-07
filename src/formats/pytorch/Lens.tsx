import type { CSSProperties } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { CheckpointData, CheckpointEntry, EntryKind } from './parser';

const colors: Record<EntryKind, string> = {
  Pickle: 'var(--c5)', Storage: 'var(--c3)', Metadata: 'var(--c2)', Unexpected: 'var(--c8)',
};
const panel = 'rounded border border-[var(--border)] bg-[var(--surface)]';
const muted = 'text-[var(--muted)]';
const row = 'flex w-full min-w-0 items-center gap-2 px-2 py-1.5 text-left';
function tint(color: string): CSSProperties {
  return { backgroundColor: 'color-mix(in oklab, ' + color + ' 17%, var(--surface))' };
}

function parts(entry: CheckpointEntry) {
  return [entry.header, entry.payload, entry.descriptor, entry.directory]
    .filter((part): part is ByteRegion => Boolean(part));
}

function Pager({ at, count, size, jump }: {
  at: number; count: number; size: number; jump: (at: number) => void;
}) {
  if (count <= size) return null;
  return (
    <div className={'flex items-center justify-between border-t border-[var(--border)] p-1 ' + muted}>
      <button type="button" disabled={!at} onClick={() => jump(at - size)}>‹ Previous</button>
      <span>{at + 1}–{Math.min(count, at + size)} of {count}</span>
      <button type="button" disabled={at + size >= count} onClick={() => jump(at + size)}>Next ›</button>
    </div>
  );
}

export function PytorchLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as CheckpointData;
  const entries = data.entries;
  const offset = selection.activeBytes[0];
  const contains = (r: ByteRegion) => offset !== undefined && r.start <= offset && offset <= r.end;
  const active = entries.find(e => parts(e).some(contains)) ??
    entries.find(e => parts(e).some(r => r.id === selection.regionId));
  const member = active ?? entries.find(e => e.kind === 'Pickle') ?? entries[0];
  const select = (r: ByteRegion, at = r.start, end = at) => {
    // The hex view can highlight small operands fully without allocating a large byte list.
    const activeBytes = end - at < 128
      ? Array.from({ length: end - at + 1 }, (_, i) => at + i)
      : [at, end];
    onSelect({ regionId: r.id, activeBytes });
  };
  if (!member) return <p className={muted}>No checkpoint members could be decoded.</p>;

  const entryPage = Math.floor(entries.indexOf(member) / 8) * 8;
  const { payload, ops } = member;
  const opIndex = ops.findIndex(op => op.start <= offset && offset <= op.end);
  const opPage = Math.floor(Math.max(opIndex, 0) / 12) * 12;
  const segments = parts(member);
  const localParts = segments.filter(r => r !== member.directory);
  const localEnd = localParts[localParts.length - 1].end;
  const localWidth = localEnd + 1 - member.header.start;
  const scale = (at: number) => (at - member.header.start) * 480 / localWidth;
  const findings = parsed.diagnostics.filter(d => d.start !== undefined &&
    segments.some(r => r.start <= d.start! && d.start! <= r.end));
  const findingIndex = findings.findIndex(d => d.start! <= offset && offset <= (d.end ?? d.start!));
  const findingPage = Math.floor(Math.max(findingIndex, 0) / 6) * 6;
  const selectFinding = (i: number) => {
    const { start, end } = findings[i];
    select(segments.find(r => r.start <= start! && start! <= r.end)!, start, end);
  };
  const selectEntry = (e: CheckpointEntry) => select(e.payload ?? e.header);
  const storageStart = payload && contains(payload) ? offset - ((offset - payload.start) % 16) : payload?.start;

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="font-semibold">Checkpoint members</h3>
        <span className={'font-mono ' + muted}>
          {[data.version && 'v' + data.version, data.byteorder && data.byteorder + '-endian',
            entries.length + ' members'].filter(Boolean).join(' · ')}
        </span>
      </div>
      <div className={panel + ' overflow-hidden'}>
        {entries.slice(entryPage, entryPage + 8).map(e => {
          const size = e.payload ? e.payload.end - e.payload.start + 1 : 0;
          const color = colors[e.kind];
          return (
            <button type="button" key={e.header.id} className={row} aria-pressed={active === e}
              style={member === e ? tint(color) : undefined} onClick={() => selectEntry(e)}>
              <svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true" className="shrink-0">
                <path d="M2 0 V9 H8 M2 9 V18" fill="none" stroke="var(--border)" />
                <rect x="8" y="5" width="7" height="8" rx={e.kind === 'Storage' ? 3 : 1} fill={color} />
              </svg>
              <span className="min-w-0 grow">
                <span className="block break-all font-mono">{e.name}</span>
                <span className={muted}>{e.kind}{e.value && ' · ' + e.value}</span>
              </span>
              <span className={'shrink-0 font-mono ' + muted}>{formatByteSize(size)}</span>
            </button>
          );
        })}
        <Pager at={entryPage} count={entries.length} size={8} jump={i => selectEntry(entries[i])} />
      </div>

      <section className={panel + ' space-y-2 p-2'}>
        <div className="break-all font-mono font-semibold">{member.name}</div>
        <figure>
          <figcaption className={'mb-1 flex justify-between gap-1 ' + muted}>
            <span>Local record layout</span>
            <span className="font-mono">{hexOffset(member.header.start)}–{hexOffset(localEnd)}</span>
          </figcaption>
          <svg viewBox="0 0 480 24" preserveAspectRatio="none" className="block h-6 w-full rounded"
            role="img" aria-label={'Byte proportions of the local ZIP record for ' + member.name}>
            {localParts.map(r => (
              <rect key={r.id} x={scale(r.start)} width={scale(r.end + 1) - scale(r.start)} y="3" height="18"
                fill={regionColorVar(r.colorIndex)} opacity={contains(r) ? 1 : 0.7}
                className="cursor-pointer" onClick={() => select(r)}>
                <title>{r.name} · {formatByteSize(r.end - r.start + 1)}</title>
              </rect>
            ))}
            {offset >= member.header.start && offset <= localEnd && (
              <path d={`M ${scale(offset + 0.5)} 0 v 24`} stroke="var(--text)"
                strokeWidth="2" pointerEvents="none" />
            )}
          </svg>
        </figure>
        <div className="grid gap-1" style={{ gridTemplateColumns: 'repeat(' + segments.length + ', minmax(0, 1fr))' }}>
          {segments.map(r => {
            const label = r === member.header ? 'Header' : r === payload ? 'Data' :
              r === member.directory ? 'Index' : 'Descriptor';
            const hot = contains(r) || selection.regionId === r.id;
            const color = regionColorVar(r.colorIndex);
            return (
              <button type="button" key={r.id} onClick={() => select(r)} aria-pressed={hot}
                title={label + ' · ' + hexOffset(r.start) + '–' + hexOffset(r.end)}
                className="min-w-0 rounded border-t-4 p-1 text-left"
                style={{ ...tint(hot ? 'var(--accent)' : color), borderColor: color }}>
                <span className="block">{label}</span>
                <span className={'font-mono ' + muted}>{hexOffset(r.start)}</span>
              </button>
            );
          })}
        </div>
        {findings.slice(findingPage, findingPage + 6).map((d, i) => (
          <button type="button" className="block w-full rounded p-1.5 text-left"
            style={tint('var(--c8)')} key={i}
            onClick={() => selectFinding(findingPage + i)}>
            <strong>{hexOffset(d.start!)} · </strong>{d.message}
          </button>
        ))}
        <Pager at={findingPage} count={findings.length} size={6} jump={selectFinding} />
      </section>

      {payload && member.readable && member.kind === 'Pickle' && (
        <section className={panel + ' overflow-hidden'}>
          <header className="flex items-center justify-between gap-1 bg-[var(--surface-2)] p-2">
            <h4 className="font-semibold">Pickle disassembly</h4>
            <span className={muted}>{ops.length} opcodes</span>
          </header>
          {ops.slice(opPage, opPage + 12).map((op, i) => {
            const hot = active === member && opIndex === opPage + i;
            return (
              <button key={op.start} type="button" className={row + ' flex-wrap font-mono'}
                aria-pressed={hot} title={hexOffset(op.start) + '–' + hexOffset(op.end)}
                style={hot || op.risk ? tint(op.risk ? 'var(--c8)' : 'var(--accent)') : undefined}
                onClick={() => select(payload, op.start, op.end)}>
                <span className={muted}>{hexOffset(op.start)}</span>
                <strong>{op.name}</strong>
                <span className="min-w-0 break-all">{op.operand}</span>
                {op.risk && <strong className="ml-auto">{op.risk}</strong>}
              </button>
            );
          })}
          <Pager at={opPage} count={ops.length} size={12} jump={i => select(payload, ops[i].start, ops[i].end)} />
        </section>
      )}
      {payload && member.readable && member.kind === 'Storage' && storageStart !== undefined && (
        <section className={panel + ' p-2'}>
          <h4 className="mb-2 font-semibold">Storage bytes <span className={'font-mono ' + muted}>{hexOffset(storageStart)}</span></h4>
          <div className="grid grid-cols-8 gap-1">
            {Array.from(bytes.subarray(storageStart, Math.min(storageStart + 16, payload.end + 1)), (b, i) => (
              <button type="button" key={i} className="rounded p-1 font-mono" onClick={() => select(payload, storageStart + i)}
                style={tint(storageStart + i === offset ? 'var(--accent)' : colors.Storage)}>
                {hex2(b)}
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
