import type { LensProps } from '../../core/types';
import { hexOffset, regionColorVar } from '../../core/rangeIndex';
import { CARDS_PER_BLOCK, CARD_SIZE, pixelTypes, readPixel } from './parser';
import type { FitsArray, FitsCard, FitsData } from './parser';

const panel = 'rounded border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2';
const controls = 'rounded border border-[var(--border)] px-2 py-1 hover:border-[var(--accent)] disabled:opacity-35';
const muted = 'font-mono text-[var(--muted)]';

type SelectRange = (id: string, start: number, length?: number) => void;

function HeaderDeck({ cards, offset, select }: {
  cards: FitsCard[];
  offset: number;
  select: SelectRange;
}) {
  const index = Math.floor(offset / CARD_SIZE);
  const selected = cards[index];
  const page = selected ? Math.floor(index / CARDS_PER_BLOCK) : 0;
  const first = page * CARDS_PER_BLOCK;
  const card = selected ?? cards[0];
  const pick = (c: FitsCard) => select(c.id, c.start, c.end - c.start + 1);
  return (
    <section className={panel}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">Header cards</h3>
        <div className="flex items-center gap-2">
          <span className={muted}>Block {page + 1} / {Math.ceil(cards.length / CARDS_PER_BLOCK)}</span>
          {cards.length > CARDS_PER_BLOCK && <>
            <button type="button" className={controls} disabled={first === 0}
              aria-label="Previous header block" onClick={() => pick(cards[first - CARDS_PER_BLOCK])}>‹</button>
            <button type="button" className={controls} disabled={first + CARDS_PER_BLOCK >= cards.length}
              aria-label="Next header block" onClick={() => pick(cards[first + CARDS_PER_BLOCK])}>›</button>
          </>}
        </div>
      </div>
      <div className="grid grid-cols-3 sm:grid-cols-4 gap-1">
        {cards.slice(first, first + CARDS_PER_BLOCK).map(c => (
          <button key={c.id} type="button" onClick={() => pick(c)} aria-pressed={c === selected}
            className="rounded border p-1 font-mono text-left overflow-hidden text-ellipsis"
            style={{
              borderColor: c === selected ? 'var(--accent)' : 'var(--border)',
              background: c === selected ? 'color-mix(in oklab, var(--c2) 22%, var(--surface))' : 'var(--surface-2)',
            }}>
            {c.keyword || '(blank)'}
          </button>
        ))}
      </div>
      <div className="flex justify-between gap-2">
        <span className={muted}>Card {card.start / CARD_SIZE + 1}</span>
        <span className={muted}>{hexOffset(card.start)} – {hexOffset(card.end)}</span>
      </div>
      <pre className="overflow-x-auto rounded bg-[var(--surface-2)] p-2 font-mono"
        aria-label="ASCII card image">{card.image.replace(/[^\x20-\x7e]/g, '·')}</pre>
    </section>
  );
}

const tileWidth = 24;
const tileHeight = 16;

function ArrayPreview({ bytes, array, offset, select }: {
  bytes: Uint8Array;
  array: FitsArray;
  offset: number;
  select: SelectRange;
}) {
  if (!array.availablePixels) {
    return <section className={panel}><h3 className="font-semibold">Primary array</h3>
      <p className={muted}>{array.declaredBytes ? 'No complete pixels available.' : 'Empty primary array.'}</p>
    </section>;
  }

  const stride = Math.abs(array.bitpix) / 8;
  const index = Math.floor((offset - array.start) / stride);
  const selected = index >= 0 && index < array.availablePixels;
  const current = selected ? index : 0;
  const [width, height = 1] = array.axes;
  const planeSize = width * height;
  const plane = Math.floor(current / planeSize);
  const planeStart = plane * planeSize;
  const left = Math.floor((current % width) / tileWidth) * tileWidth;
  const bottom = Math.floor((Math.floor(current / width) % height) / tileHeight) * tileHeight;
  const cols = Math.min(tileWidth, width - left);
  const rows = Math.min(tileHeight, height - bottom);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const cells = [];
  let min: number | bigint = Infinity;
  let max: number | bigint = -Infinity;
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < cols; x++) {
      const i = planeStart + (bottom + y) * width + left + x;
      if (i >= array.availablePixels) break;
      const value = readPixel(view, array, i);
      if (Number.isFinite(Number(value))) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
      cells.push({ i, x, y, value });
    }
  }

  // Subtract integer counts before conversion so adjacent 64-bit values
  // still have distinguishable intensities above Number.MAX_SAFE_INTEGER.
  function intensity(value: number | bigint) {
    if (!Number.isFinite(Number(value))) return 'var(--muted)';
    let t = 0.5;
    if (min !== max) {
      if (typeof value === 'bigint' && typeof min === 'bigint' && typeof max === 'bigint') {
        t = Number(value - min) / Number(max - min);
      } else {
        const lo = Number(min);
        const hi = Number(max);
        t = Number.isFinite(hi - lo)
          ? (Number(value) - lo) / (hi - lo)
          : (Number(value) / 2 - lo / 2) / (hi / 2 - lo / 2);
      }
    }
    return `color-mix(in oklab, var(--c5) ${8 + 92 * Math.sqrt(t)}%, var(--surface-2))`;
  }
  const pick = (i: number) => select('array', array.start + i * stride, stride);
  function jump(label: string, x: number, y: number, p = plane) {
    const i = p * planeSize + y * width + x;
    return <button type="button" className={controls} key={label}
      disabled={x < 0 || x >= width || y < 0 || y >= height || i < 0 || i >= array.availablePixels}
      onClick={() => pick(i)}>{label}</button>;
  }

  return (
    <section className={panel}>
      <div className="flex flex-wrap items-baseline justify-between gap-1">
        <h3 className="font-semibold">Primary array</h3>
        <span className={muted}>{array.axes.join(' × ')} · {pixelTypes.get(array.bitpix)}</span>
      </div>
      <figure className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-2">
        <svg viewBox={`0 0 ${cols} ${rows}`} className="mx-auto block w-full"
          style={{ maxWidth: cols * 20 }} role="group" aria-label="Primary array pixel preview">
          {cells.map(({ i, x, y, value }) => {
            const label = `Pixel (${left + x + 1}, ${bottom + y + 1}) = ${value}`;
            return <rect key={i} x={x + 0.035} y={rows - y - 1 + 0.035} width={0.93} height={0.93}
              fill={intensity(value)} stroke={i === index ? 'var(--text)' : 'none'} strokeWidth={0.13}
              tabIndex={0} role="button" aria-label={label} aria-pressed={i === index}
              className="cursor-pointer" onClick={() => pick(i)}
              onKeyDown={event => {
                if (event.key === 'Enter' || event.key === ' ') {
                  event.preventDefault();
                  pick(i);
                }
              }}><title>{label}</title></rect>;
          })}
        </svg>
        <figcaption className="mt-2 flex flex-wrap justify-between gap-1 font-mono text-[var(--muted)]">
          <span>x {left + 1}–{left + cols} · y {bottom + 1}–{bottom + rows}</span>
          <span>{min <= max ? `Stored range ${min}…${max}` : 'No finite values'}</span>
        </figcaption>
      </figure>
      {(width > cols || height > rows || array.axes.length > 2) && (
        <div className="flex flex-wrap items-center gap-1">
          {width > cols && [jump('← x', left - tileWidth, bottom), jump('x →', left + tileWidth, bottom)]}
          {height > rows && [jump('↓ y', left, bottom - tileHeight), jump('y ↑', left, bottom + tileHeight)]}
          {array.axes.length > 2 && <>
            {jump('Previous plane', 0, 0, plane - 1)}
            <span className={muted}>Plane {plane + 1}</span>
            {jump('Next plane', 0, 0, plane + 1)}
          </>}
        </div>
      )}
      {selected && <p className="font-mono">
        Pixel ({current % width + 1}, {Math.floor(current / width) % height + 1})
        {' · '}{String(readPixel(view, array, current))} at {hexOffset(array.start + current * stride)}
      </p>}
    </section>
  );
}

export function FitsLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const { cards, array } = parsed.data as FitsData;
  const region = parsed.regions.find(r => r.id === selection.regionId);
  const selectedCard = cards.find(c => c.id === selection.regionId);
  const offset = selection.activeBytes[0] ?? selectedCard?.start ?? region?.start ?? -1;
  const select: SelectRange = (regionId, start, length = 1) => {
    onSelect({ regionId, activeBytes: Array.from({ length }, (_, i) => start + i) });
  };

  return <div className="space-y-3 text-xs text-[var(--text)]">
    <h2 className="font-semibold">Primary HDU layout</h2>
    {parsed.regions.length > 0 && <div>
      <svg viewBox="0 0 100 3" preserveAspectRatio="none" className="block h-4 w-full rounded"
        aria-hidden="true">
        {parsed.regions.map(r => <rect key={r.id} x={100 * r.start / bytes.length} y="0"
          width={100 * (r.end - r.start + 1) / bytes.length} height="3"
          fill={regionColorVar(r.colorIndex)} opacity={offset >= r.start && offset <= r.end ? 1 : 0.6} />)}
      </svg>
      <div className="mt-2 flex flex-wrap gap-1">
        {parsed.regions.map(r => <button key={r.id} type="button" className={controls}
          aria-pressed={offset >= r.start && offset <= r.end}
          style={{ borderColor: offset >= r.start && offset <= r.end ? 'var(--accent)' : undefined }}
          onClick={() => select(r.id, r.start)}>
          <span aria-hidden="true" style={{ color: regionColorVar(r.colorIndex) }}>■ </span>
          {r.name} · {r.end - r.start + 1} B
        </button>)}
      </div>
    </div>}
    {cards.length > 0 ? <HeaderDeck cards={cards} offset={offset} select={select} />
      : <p className={muted}>No recognizable primary header.</p>}
    {array && <ArrayPreview bytes={bytes} array={array} offset={offset} select={select} />}
  </div>;
}
