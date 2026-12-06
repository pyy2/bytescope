import { hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { LensProps } from '../../core/types';
import { pixelOffset, type PixelLayout } from './parser';

function PixelGrid({ bytes, selection, onSelect, layout }: LensProps & { layout: PixelLayout }) {
  const { width, height, stride, offset, bytesPerPixel } = layout;
  const selected = selection.activeBytes[0];
  const delta = selected - offset;
  const row = Math.floor(delta / stride);
  const inArray = delta >= 0 && row < height && selected < bytes.length;
  const x = Math.floor((delta % stride) / bytesPerPixel);
  const y = layout.topDown ? row : height - 1 - row;
  // Follow a hex selection into its tile without materializing the whole image.
  const left = inArray ? Math.floor(Math.min(x, width - 1) / 16) * 16 : 0;
  const top = inArray ? Math.floor(y / 12) * 12 : 0;
  const columns = Math.min(16, width - left);
  const rows = Math.min(12, height - top);
  const active = new Set(selection.activeBytes);
  const padding = stride - width * bytesPerPixel;
  const cells = Array.from({ length: rows * columns }, (_, i) => {
    const px = left + i % columns;
    const py = top + Math.floor(i / columns);
    const start = pixelOffset(layout, px, py);
    const available = start + bytesPerPixel <= bytes.length;
    const color = available ? '#' + hex2(bytes[start + 2]) + hex2(bytes[start + 1]) + hex2(bytes[start]) : undefined;
    const range = Array.from({ length: bytesPerPixel }, (_, index) => start + index);
    const hot = available && range.some(byte => active.has(byte));
    const label = `Pixel (${px}, ${py}) · ${color ?? 'missing'} · ${hexOffset(start)}`;
    return (
      <button key={i} type="button" title={label} aria-label={label} aria-pressed={hot} disabled={!available}
        className="aspect-square min-w-0 cursor-pointer disabled:cursor-default"
        style={{
          background: color ?? 'var(--surface-2)',
          boxShadow: hot ? 'inset 0 0 0 2px var(--text), inset 0 0 0 4px var(--surface)' : undefined,
        }}
        onClick={() => onSelect({ regionId: 'pixels', activeBytes: range })}
      />
    );
  });
  return (
    <figure className="rounded border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2">
      <figcaption className="flex flex-wrap justify-between gap-2">
        <strong>Pixel grid</strong>
        <span>{layout.topDown ? '↓ Top-down' : '↑ Bottom-up'} · {stride} B per row · {padding} B padding</span>
      </figcaption>
      <div className="grid gap-px mx-auto bg-[var(--border)]"
        style={{ gridTemplateColumns: `repeat(${columns}, 1fr)`, maxWidth: columns * 22 }}>
        {cells}
      </div>
      <div className="font-mono text-[var(--muted)]">
        {inArray
          ? x >= width ? `Scanline padding · row ${y}` : `Pixel (${x}, ${y}) · ${hexOffset(pixelOffset(layout, x, y))}`
          : `Columns ${left}–${left + columns - 1} · rows ${top}–${top + rows - 1}`}
      </div>
    </figure>
  );
}

export function BmpLens(props: LensProps) {
  const { parsed, selection, onSelect } = props;
  const layout = parsed.data as PixelLayout | undefined;
  return (
    <section className="space-y-3 text-xs text-[var(--text)]">
      <strong>{parsed.summary}</strong>
      <div className="flex flex-wrap gap-1.5">
        {parsed.regions.map(region => {
          const color = regionColorVar(region.colorIndex);
          const hot = selection.regionId === region.id;
          return (
            <button key={region.id} type="button" aria-pressed={hot}
              className="rounded border px-2 py-1 text-left"
              style={{
                borderColor: hot ? 'var(--accent)' : color,
                background: `color-mix(in oklab, ${color} ${hot ? 28 : 9}%, var(--surface))`,
              }}
              onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}>
              <span className="block">{region.name}</span>
              <span className="font-mono text-[var(--muted)]">{hexOffset(region.start)}–{hexOffset(region.end)}</span>
            </button>
          );
        })}
      </div>
      {layout && <PixelGrid {...props} layout={layout} />}
      {!layout && parsed.regions.some(r => r.id === 'pixels') &&
        <p>Pixel preview requires uncompressed 24-bit or 32-bit RGB with a valid layout.</p>}
    </section>
  );
}
