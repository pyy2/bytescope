import type { CSSProperties } from 'react';
import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { OggData, OggPage } from './parser';

const windowSize = 8;
const muted = 'text-[var(--muted)]';
const panel = 'rounded-md border border-[var(--border)] bg-[var(--surface)]';
const control = 'cursor-pointer rounded border px-2 py-1';

function tint(color: string, selected: boolean): CSSProperties {
  return {
    backgroundColor: `color-mix(in oklab, ${color} ${selected ? 25 : 9}%, var(--surface))`,
    borderColor: selected ? 'var(--accent)' : 'var(--border)',
  };
}

function Multiplex({ pages, pageIndex, onPage }: {
  pages: OggPage[];
  pageIndex: number;
  onPage: (page: OggPage) => void;
}) {
  const first = Math.floor(pageIndex / windowSize) * windowSize;
  const visible = pages.slice(first, first + windowSize);
  const serials = [...new Set(visible.map(page => page.serial))];
  const columns = `6.2rem repeat(${visible.length}, minmax(3.2rem, 1fr))`;
  const navClass = `${control} border-[var(--border)] disabled:opacity-40`;

  return (
    <section className={panel} aria-label="Bitstream multiplex timeline">
      <div className="flex flex-wrap items-center justify-between gap-2 p-3">
        <h3 className="font-semibold">Multiplex timeline</h3>
        <div className="flex items-center gap-2">
          {pages.length > windowSize && (
            <button type="button" className={navClass} disabled={first === 0}
              aria-label="Previous timeline window" onClick={() => onPage(pages[first - windowSize])}>←</button>
          )}
          <span className={muted}>Pages {first + 1}–{first + visible.length} of {pages.length}</span>
          {pages.length > windowSize && (
            <button type="button" className={navClass} disabled={first + windowSize >= pages.length}
              aria-label="Next timeline window" onClick={() => onPage(pages[first + windowSize])}>→</button>
          )}
        </div>
      </div>
      <div className="overflow-x-auto px-3 pb-3">
        <div className="grid items-center gap-x-1 gap-y-2" style={{ gridTemplateColumns: columns }}>
          <span className={muted}>Stream serial</span>
          {visible.map(page => (
            <span key={page.index} className={`text-center font-mono ${muted}`}>{page.index + 1}</span>
          ))}
          {serials.map((serial, row) => {
            const lanePages = visible.filter(page => page.serial === serial);
            const lane = regionColorVar(lanePages[0].streamIndex + 1);
            const gridRow = row + 2;
            return (
              <div key={serial} className="contents">
                <span className="font-mono" style={{ gridRow, gridColumn: 1, color: lane }}>
                  {hexOffset(serial, 8)}
                </span>
                <span aria-hidden="true" className="h-px" style={{
                  gridRow, gridColumn: '2 / -1',
                  background: `color-mix(in oklab, ${lane} 55%, var(--border))`,
                }} />
                {lanePages.map(page => (
                  <button key={page.index} type="button"
                    aria-label={`Page ${page.index + 1}, stream ${hexOffset(serial, 8)}, sequence ${page.sequence}`}
                    aria-pressed={page.index === pageIndex}
                    className="relative flex min-h-10 cursor-pointer flex-col items-center justify-center rounded border font-mono"
                    style={{ gridRow, gridColumn: page.index - first + 2, ...tint(lane, page.index === pageIndex) }}
                    onClick={() => onPage(page)}>
                    <strong>#{page.sequence}</strong>
                    <span className="text-[10px]">
                      {[(page.flags & 2) && 'BOS', (page.flags & 1) && 'CONT', (page.flags & 4) && 'EOS']
                        .filter(Boolean).join(' ')}
                    </span>
                  </button>
                ))}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}

export function OggLens({ parsed, selection, onSelect }: LensProps) {
  const pages = (parsed.data as OggData).pages;
  if (!pages.length) {
    return <p className={`text-xs ${muted}`}>{parsed.diagnostics[0]?.message ?? 'No pages to display.'}</p>;
  }

  const active = selection.activeBytes[0];
  const regionPage = pages.find(page => [page.header, page.table, page.body]
    .some(region => region && region.id === selection.regionId));
  const selectedPage = regionPage ?? pages.find(page => active >= page.header.start && active <= page.end);
  const page = selectedPage ?? pages[0];
  const inRemainder = selection.regionId === 'ogg-remainder';
  const color = regionColorVar(page.streamIndex + 1);
  function select(regionId: string, offset: number, length = 1) {
    onSelect({ regionId, activeBytes: Array.from({ length }, (_, i) => offset + i), hoverByte: null });
  }

  let payloadOffset = page.header.end + 1 + page.segmentCount;
  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <Multiplex pages={pages} pageIndex={page.index} onPage={p => select(p.header.id, p.header.start)} />
      {inRemainder ? <p className={muted}>Selection falls outside the decoded pages.</p> : (
        <>
          <section className={`${panel} p-3`} aria-label="Selected page header">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h3 className="font-semibold">Page {page.index + 1} header</h3>
              <span className={`font-mono ${muted}`}>{hexOffset(page.header.start)}–{hexOffset(page.header.end)}</span>
            </div>
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
              {page.header.fields?.map(field => {
                const offset = field.offset!;
                const length = field.length!;
                const hot = active >= offset && active < offset + length;
                return (
                  <button key={field.key} type="button" aria-pressed={hot}
                    className={`${control} min-w-0 text-left`} style={tint(color, hot)}
                    onClick={() => select(page.header.id, offset, length)}>
                    <span className={`block ${muted}`}>{field.key}</span>
                    <strong className="block break-all font-mono">{field.value}</strong>
                    {field.key === 'CRC' && <small>{page.crcStatus}</small>}
                    {field.key === 'Granule position' && page.granule === '-1' && <small>No packet ends</small>}
                  </button>
                );
              })}
            </div>
          </section>
          <section className={`${panel} p-3`} aria-label="Lacing segment table">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h3 className="font-semibold">Lacing segment table</h3>
              <span className={muted}>{page.laces.length} of {page.segmentCount} entries</span>
            </div>
            {page.laces.length === 0 ? (
              <p className={muted}>{page.segmentCount ? 'Lacing entries are missing.' : 'This page has no segments.'}</p>
            ) : (
              <div className="max-h-64 overflow-auto">
                <table className="w-full text-left">
                  <thead className={`sticky top-0 bg-[var(--surface)] ${muted}`}>
                    <tr><th>Lace byte</th><th>Size</th><th>Packet</th><th>Payload bytes</th></tr>
                  </thead>
                  <tbody>
                    {Array.from(page.laces, (size, i) => {
                      const laceOffset = page.header.end + 1 + i;
                      const start = payloadOffset;
                      payloadOffset += size;
                      const available = Math.min(size, Math.max(0, page.end - start + 1));
                      const hot = active === laceOffset || (active >= start && active < start + available);
                      return (
                        <tr key={laceOffset} style={{ background: hot ? 'var(--surface-2)' : undefined }}>
                          <td className="py-1">
                            <button type="button" className={`${control} font-mono`} style={tint('var(--c3)', hot)}
                              aria-label={`Lacing entry ${i + 1} at ${hexOffset(laceOffset)}`}
                              onClick={() => select(page.table!.id, laceOffset)}>{hexOffset(laceOffset)}</button>
                          </td>
                          <td className="pr-2 font-mono">
                            {size} B
                            <div className="h-1 rounded bg-[var(--border)]">
                              <div className="h-full rounded bg-[var(--c3)]" style={{ width: `${size / 255 * 100}%` }} />
                            </div>
                          </td>
                          <td>{size === 255 ? 'Continues' : 'Ends'}</td>
                          <td className="font-mono">
                            {available > 0 ? (
                              <button type="button" className="cursor-pointer text-[var(--accent)] underline"
                                onClick={() => select(page.body!.id, start, available)}>
                                {hexOffset(start)}–{hexOffset(start + available - 1)}
                              </button>
                            ) : size === 0 ? 'Empty' : 'Missing'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}
