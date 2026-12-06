import { useEffect, useState } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import type { IconData, IconEntry } from './parser';

function Preview({ bytes, entry }: { bytes: Uint8Array; entry: IconEntry }) {
  const [url, setUrl] = useState('');
  const [failed, setFailed] = useState('');
  useEffect(() => {
    setUrl('');
    const { image, payload, offset, size, width, height } = entry;
    if (!payload || image.width !== width || image.height !== height ||
        size > 4 * 1024 * 1024 || offset + size > bytes.length) return;

    const parts: BlobPart[] = [];
    if (image.encoding === 'BMP (DIB)') {
      // A standalone icon wrapper lets the browser apply the DIB transparency mask.
      const header = new Uint8Array(22);
      header.set([0, 0, 1, 0, 1, 0, width % 256, height % 256]);
      header[8] = bytes[entry.record.start + 2];
      const view = new DataView(header.buffer);
      view.setUint32(14, size, true);
      view.setUint32(18, 22, true);
      parts.push(header);
    }
    parts.push(bytes.slice(offset, offset + size));
    const type = image.encoding === 'PNG' ? 'image/png' : 'image/x-icon';
    if (typeof URL.createObjectURL !== 'function') return;
    const objectUrl = URL.createObjectURL(new Blob(parts, { type }));
    setUrl(objectUrl);
    return () => {
      if (typeof URL.revokeObjectURL === 'function') URL.revokeObjectURL(objectUrl);
    };
  }, [bytes, entry]);

  return url && failed !== url ? (
    <img src={url} alt={`${entry.width} by ${entry.height} image`}
      className="h-14 w-14 object-contain" style={{ imageRendering: 'pixelated' }}
      onError={() => setFailed(url)} />
  ) : <span className="text-[var(--muted)]">Preview unavailable</span>;
}

export function IcoLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const { entries, cursor } = parsed.data as IconData;
  function active(region?: ByteRegion) {
    return !!region && (selection.regionId === region.id ||
      selection.activeBytes.some(byte => byte >= region.start && byte <= region.end));
  }
  function select(region: ByteRegion) {
    onSelect({ regionId: region.id, activeBytes: [region.start] });
  }
  function style(region?: ByteRegion) {
    const color = `var(--c${region?.colorIndex ?? 8})`;
    return {
      borderColor: active(region) ? 'var(--accent)' : 'var(--border)',
      background: `color-mix(in oklab, ${color} ${active(region) ? 23 : 8}%, var(--surface))`,
    };
  }
  const header = parsed.regions[0];
  const selectedIndex = entries.findIndex(entry =>
    selection.regionId === entry.record.id || selection.regionId === entry.payload?.id);
  const selected = entries[selectedIndex] ?? entries.find(entry => active(entry.record) || active(entry.payload));
  const pageSize = 6;
  const first = Math.floor((selected?.index ?? 0) / pageSize) * pageSize;
  const page = entries.slice(first, first + pageSize);
  const button = 'rounded border p-2 text-left';
  return (
    <section className="space-y-3 text-xs text-[var(--text)]" aria-label="Windows icon directory">
      {header && (
        <button type="button" className={`${button} flex w-full items-center justify-between`}
          aria-pressed={active(header)} style={style(header)} onClick={() => select(header)}>
          <strong>ICONDIR · {cursor ? 'Cursor' : 'Icon'}</strong>
          <span>{header.fields ? `${header.fields[2].value} images` : 'Incomplete header'}</span>
        </button>
      )}
      {entries.length > pageSize && (
        <nav className="flex items-center justify-between" aria-label="Directory pages">
          <button disabled={!first} onClick={() => select(entries[first - pageSize].record)}>← Previous</button>
          <span>{first + 1}–{first + page.length} of {entries.length}</span>
          <button disabled={first + page.length === entries.length}
            onClick={() => select(entries[first + pageSize].record)}>Next →</button>
        </nav>
      )}
      <div className="grid gap-2 sm:grid-cols-2">
        {page.map(entry => (
          <article key={entry.index} className="overflow-hidden rounded border border-[var(--border)]">
            <button type="button" className="flex w-full justify-between border-b p-2 font-mono"
              aria-pressed={active(entry.record)} style={style(entry.record)} onClick={() => select(entry.record)}>
              <span>ICONDIRENTRY {entry.index + 1}</span>
              <span>0x{entry.record.start.toString(16)}</span>
            </button>
            <button type="button" className="block w-full border p-2 text-left" disabled={!entry.payload}
              style={style(entry.payload)} aria-pressed={active(entry.payload)}
              onClick={() => entry.payload && select(entry.payload)}>
              <span className="flex h-20 items-center justify-center rounded bg-[var(--surface-2)]">
                <Preview entry={entry} bytes={bytes} />
              </span>
              <span className="mt-2 flex items-baseline justify-between">
                <strong>{entry.width} × {entry.height}</strong>
                <span>{entry.image.encoding}</span>
              </span>
              <span className="font-mono text-[var(--muted)]">
                {entry.size} B @ 0x{entry.offset.toString(16)}
              </span>
            </button>
          </article>
        ))}
      </div>
      {selected?.record.fields && (
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-4">
          {selected.record.fields.map(field => (
            <button key={field.key} className={button} type="button"
              style={{ borderColor: selection.activeBytes.some(byte =>
                byte >= field.offset! && byte < field.offset! + field.length!) ? 'var(--accent)' : 'var(--border)' }}
              onClick={() => onSelect({
                regionId: selected.record.id,
                activeBytes: Array.from({ length: field.length! }, (_, i) => field.offset! + i),
              })}>
              <span className="block text-[var(--muted)]">{field.key}</span>
              <strong>{field.value}</strong>
            </button>
          ))}
        </div>
      )}
      {!entries.length && <p className="text-[var(--muted)]">No complete image entries.</p>}
    </section>
  );
}
