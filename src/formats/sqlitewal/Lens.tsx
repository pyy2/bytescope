import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { WalData } from './parser';

const surface = 'rounded-lg border border-[var(--border)] bg-[var(--surface)]';
const caption = 'text-[var(--muted)] text-xs';
const navButton = 'rounded border border-[var(--border)] px-2 py-1 disabled:opacity-40';

export function WalLens({ parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as WalData;
  const { header, frames } = data;
  if (!header) return <p className={caption}>No WAL header bytes available.</p>;

  const offset = selection.activeBytes[0] ??
    parsed.regions.find(region => region.id === selection.regionId)?.start ?? 0;
  const index = offset >= 32 && frames.length && data.pageSize
    ? Math.min(frames.length, 1 + Math.floor((offset - 32) / (24 + data.pageSize)))
    : 0;
  const frame = frames[index - 1];
  const region = frame?.header ?? header;
  const page = frame?.page;
  const checksum = frame ? frame.checksum : data.checksum;
  const remainder = data.remainder && offset >= data.remainder.start;
  const firstVisible = Math.max(0, Math.min(index - 2, frames.length - 3));
  const visible = frames.slice(firstVisible, firstVisible + 3);

  function select(target: ByteRegion, start = target.start, length = 1) {
    onSelect({
      regionId: target.id,
      activeBytes: Array.from({ length }, (_, i) => start + i),
    });
  }

  function node(target: ByteRegion, label: string, detail: string, color: string, current: boolean) {
    return (
      <button
        type="button" key={target.id} aria-pressed={current}
        onClick={() => select(target)}
        className="relative min-w-0 flex-1 rounded-md border px-1.5 py-2 text-left"
        style={{
          borderColor: current ? 'var(--accent)' : 'var(--border)',
          background: `color-mix(in oklab, ${color} ${current ? 20 : 8}%, var(--surface))`,
        }}
      >
        <span className="flex items-center gap-1.5 font-semibold">
          <span className="h-2 w-2 shrink-0 rounded-full" style={{ background: color }} />
          {label}
        </span>
        <span className={caption}>{detail}</span>
      </button>
    );
  }

  return (
    <section aria-label="WAL checksum chain" className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">WAL checksum chain</h3>
        {data.order && <span className={caption}>{data.order === 'little' ? 'Little' : 'Big'}-endian input words</span>}
      </div>

      <nav aria-label="WAL header and frames" className="space-y-2">
        <div className="relative flex items-stretch gap-2">
          <span aria-hidden="true" className="absolute inset-x-0 top-1/2 border-t-2 border-[var(--border)]" />
          {node(header, 'Header', 'Seed', regionColorVar(1), !frame && !remainder)}
          {visible.map(item => node(
            item.header, `Frame ${item.index}`,
            item.commitSize ? `Commit · ${item.commitSize} pp.` : `Page ${item.pageNumber ?? '…'}`,
            regionColorVar(item.validPrefix ? 3 : 8), item === frame,
          ))}
          {data.remainder && node(data.remainder, 'Tail', 'Unparsed', regionColorVar(8), Boolean(remainder))}
        </div>
        {frames.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className={caption}>
              {data.lastCommit ? `Last verified commit at frame ${data.lastCommit}` : 'No verified commit'}
            </span>
            <div className="flex gap-1">
              <button type="button" className={navButton} disabled={!index}
                onClick={() => select(frames[index - 2]?.header ?? header)}>Previous</button>
              <button type="button" className={navButton} disabled={index >= frames.length}
                onClick={() => select(frames[index].header)}>Next</button>
            </div>
          </div>
        )}
      </nav>

      {remainder ? <p className={caption}>{data.remainder?.summary}</p> : (
        <div className={`${surface} space-y-3 p-3`}>
          <div className="flex flex-wrap items-baseline justify-between gap-1">
            <h4 className="font-semibold">{region.name}</h4>
            <span className={`${caption} font-mono`}>{hexOffset(region.start)}–{hexOffset(region.end)}</span>
          </div>
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
            {region.fields?.map(field => {
              const start = field.offset!;
              const active = offset >= start && offset < start + 4 &&
                (selection.activeBytes.length > 0 || selection.regionId === region.id);
              return (
                <button key={start} type="button" aria-pressed={active}
                  onClick={() => select(region, start, 4)}
                  className="rounded border p-2 text-left"
                  style={{
                    borderColor: active ? 'var(--accent)' : 'var(--border)',
                    background: active ? 'color-mix(in oklab, var(--accent) 14%, var(--surface))' : 'var(--surface-2)',
                  }}>
                  <span className={caption}>{field.key}</span>
                  <span className="block break-all font-mono">{field.value}</span>
                </button>
              );
            })}
          </div>
          {page && (
            <button type="button" aria-pressed={offset >= page.start && offset <= page.end}
              onClick={() => select(page)}
              className="w-full rounded border px-2 py-2 text-left"
              style={{
                borderColor: offset >= page.start && offset <= page.end ? 'var(--accent)' : 'var(--border)',
                background: 'color-mix(in oklab, var(--c5) 12%, var(--surface))',
              }}>
              Page {frame.pageNumber} image
              <span className="ml-2 font-mono text-[var(--muted)]">{page.end - page.start + 1} B · {hexOffset(page.start)}</span>
            </button>
          )}
          <div className="space-y-1 border-t border-[var(--border)] pt-2">
            <div className="flex flex-wrap justify-between gap-1">
              <strong>{frame ? 'Cumulative checksum' : 'Header checksum'}</strong>
              <span>{checksum ? (checksum.matches ? 'Match' : 'Mismatch') : 'Incomplete or unavailable'}</span>
            </div>
            {checksum && (
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 font-mono">
                <dt className={caption}>Stored</dt>
                <dd>{checksum.stored.map(word => hexOffset(word, 8)).join(' · ')}</dd>
                <dt className={caption}>Computed</dt>
                <dd>{checksum.computed.map(word => hexOffset(word, 8)).join(' · ')}</dd>
              </dl>
            )}
            {frame && (
              <p className={caption}>
                {frame.saltsMatch !== undefined && (frame.saltsMatch ? 'Salts match. ' : 'Salt mismatch. ')}
                {frame.validPrefix
                  ? (frame.index <= data.lastCommit ? 'Included in a verified commit.' : 'Awaiting a commit.')
                  : 'Outside the verified frame chain.'}
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
