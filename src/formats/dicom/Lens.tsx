import { useId } from 'react';
import type { CSSProperties, KeyboardEvent } from 'react';
import { formatByteSize, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { ByteRegion, LensProps } from '../../core/types';
import type { DicomData, DicomElement } from './parser';

function buttonStyle(region: ByteRegion, active: boolean): CSSProperties {
  const color = regionColorVar(region.colorIndex);
  return {
    borderColor: active ? color : 'var(--border)',
    backgroundColor: active
      ? `color-mix(in oklab, ${color} 20%, var(--surface))`
      : 'var(--surface-2)',
  };
}

interface PixelTileProps {
  bytes: Uint8Array;
  pixel: DicomElement;
  rows: number;
  columns: number;
  invert: boolean;
  selectedByte?: number;
  selectByte: (offset: number) => void;
}

function PixelTile({ bytes, pixel, rows, columns, invert, selectedByte, selectByte }: PixelTileProps) {
  const available = Math.min(rows * columns, pixel.end + 1 - pixel.valueStart);
  const index = selectedByte === undefined ? -1 : selectedByte - pixel.valueStart;
  const selected = index >= 0 && index < available;
  const column = selected ? index % columns : 0;
  const row = selected ? Math.floor(index / columns) : 0;
  // Keep one source byte per cell, including when a hex selection is far into a large image.
  const tileSize = 32;
  const left = column - column % tileSize;
  const top = row - row % tileSize;
  const width = Math.min(tileSize, columns - left);
  const height = Math.min(tileSize, rows - top);
  const hatch = useId();
  const cells = [];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const offset = pixel.valueStart + (top + y) * columns + left + x;
      if (offset > pixel.end) break;
      const grey = invert ? 255 - bytes[offset] : bytes[offset];
      cells.push(
        <rect key={offset} x={x} y={y} width={1} height={1}
          fill={`rgb(${grey}, ${grey}, ${grey})`}
          onClick={() => selectByte(offset)}>
          <title>{`Row ${top + y + 1}, column ${left + x + 1} · ${hexOffset(offset)} · ${bytes[offset]}`}</title>
        </rect>,
      );
    }
  }

  function move(event: KeyboardEvent<SVGSVGElement>) {
    const steps: Record<string, number> = {
      ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns, Enter: 0,
    };
    if (!(event.key in steps) || !available) return;
    event.preventDefault();
    const next = selected ? index + steps[event.key] : 0;
    selectByte(pixel.valueStart + Math.min(available - 1, Math.max(0, next)));
  }

  return (
    <figure className="space-y-1.5">
      <svg viewBox={`0 0 ${width} ${height}`} tabIndex={0} role="group"
        aria-label="Pixel matrix, use arrow keys to inspect samples" onKeyDown={move}
        className="block w-full h-44 rounded border border-[var(--border)] bg-[var(--surface-2)] cursor-crosshair">
        <defs>
          <pattern id={hatch} width="1" height="1" patternUnits="userSpaceOnUse">
            <path d="M0 1L1 0" stroke="var(--muted)" strokeWidth=".12" />
          </pattern>
        </defs>
        <rect width={width} height={height} fill={`url(#${hatch})`} />
        <g shapeRendering="crispEdges">{cells}</g>
        {selected && (
          <rect x={column - left + 0.06} y={row - top + 0.06} width=".88" height=".88"
            fill="none" stroke="var(--accent)" strokeWidth=".18" pointerEvents="none" />
        )}
      </svg>
      <figcaption className="flex flex-wrap justify-between gap-1 text-[var(--muted)] font-mono">
        <span>Frame 1 · rows {top + 1}–{top + height} · columns {left + 1}–{left + width}</span>
        {selected && <span>{hexOffset(selectedByte!)} · sample {bytes[selectedByte!]}</span>}
        {available < rows * columns && <span>Hatching marks missing samples</span>}
      </figcaption>
    </figure>
  );
}

export function DicomLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as DicomData;
  const { elements } = data;
  const regions = parsed.regions;
  const selectedByte = selection.activeBytes[0];
  const active = regions.find(r => selectedByte >= r.start && selectedByte <= r.end)
    ?? regions.find(r => r.id === selection.regionId) ?? regions[0];
  const element = elements.find(e => e.id === active?.id);
  const byTag = new Map(elements.map(e => [e.tag, e]));
  const rows = Number(byTag.get('0028,0010')?.value);
  const columns = Number(byTag.get('0028,0011')?.value);
  const photo = byTag.get('0028,0004')?.value;
  const pixel = byTag.get('7FE0,0010');
  const canPreview = pixel && !data.encapsulated && pixel.declaredLength !== 0xffffffff && pixel.end >= pixel.valueStart
    && (pixel.vr === 'OB' || (pixel.vr === 'OW' && data.transferSyntax !== '1.2.840.10008.1.2.2'))
    && Number.isInteger(rows) && rows > 0 && rows <= 65535
    && Number.isInteger(columns) && columns > 0 && columns <= 65535
    && byTag.get('0028,0100')?.value === '8' && byTag.get('0028,0101')?.value === '8'
    && byTag.get('0028,0102')?.value === '7' && byTag.get('0028,0103')?.value === '0'
    && byTag.get('0028,0002')?.value === '1' && (photo === 'MONOCHROME1' || photo === 'MONOCHROME2');
  const sensitive = elements.filter(e => e.sensitive);
  const stages = [
    { label: 'Preamble', items: regions.filter(r => r.id === 'preamble') },
    { label: 'DICM', items: regions.filter(r => r.id === 'prefix') },
    { label: 'File meta', items: elements.filter(e => e.isMeta) },
    { label: 'Dataset', items: elements.filter(e => !e.isMeta && e.tag !== '7FE0,0010') },
    { label: 'Pixels', items: elements.filter(e => e.tag === '7FE0,0010') },
    { label: 'Unparsed', items: regions.filter(r => r.id === 'remainder') },
  ].filter(stage => stage.items.length > 0);

  function select(region: ByteRegion, offset = region.start) {
    onSelect({ regionId: region.id, activeBytes: [offset] });
  }

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <header className="flex items-baseline justify-between gap-2">
        <h3 className="font-semibold">DICOM file anatomy</h3>
        <span className="font-mono text-[var(--muted)]">{formatByteSize(bytes.length)}</span>
      </header>
      <div className="flex flex-wrap gap-1">
        {stages.map(({ label, items }) => {
          const selected = items.some(r => r.id === active?.id);
          const count = items.reduce((total, r) => total + r.end - r.start + 1, 0);
          return (
            <button key={label} type="button" aria-pressed={selected}
              className="flex-1 rounded border p-2 text-left whitespace-nowrap"
              style={buttonStyle(items[0], selected)} onClick={() => select(items[0])}>
              <span className="block font-semibold">{label}</span>
              <span className="font-mono text-[var(--muted)]">{formatByteSize(count)}</span>
            </button>
          );
        })}
      </div>

      {pixel && (
        <section className="space-y-2 rounded border border-[var(--border)] p-2">
          <div className="flex items-baseline justify-between gap-2">
            <h4 className="font-semibold">Pixel matrix</h4>
            <span className="font-mono">{[byTag.get('0008,0060')?.value,
              rows && columns ? `${columns} × ${rows}` : undefined, photo].filter(Boolean).join(' · ')}</span>
          </div>
          {canPreview ? (
            <PixelTile bytes={bytes} pixel={pixel} rows={rows} columns={columns}
              invert={photo === 'MONOCHROME1'} selectedByte={selectedByte}
              selectByte={offset => select(pixel, offset)} />
          ) : (
            <p className="text-[var(--muted)]">
              {data.encapsulated
                ? 'Pixel data is encapsulated. Select the pixel element to inspect its encoded bytes.'
                : 'Pixel previews require native unsigned 8-bit monochrome samples.'}
            </p>
          )}
        </section>
      )}

      {sensitive.length > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded border p-2"
          style={buttonStyle(sensitive[0], true)}>
          <span><strong>PHI warning</strong> · {sensitive.length} potentially identifying {sensitive.length === 1 ? 'field' : 'fields'}</span>
          <button type="button" className="underline" onClick={() => select(sensitive[0], sensitive[0].valueStart)}>
            Inspect metadata
          </button>
        </div>
      )}

      {active ? (
        <section className="space-y-2 rounded border border-[var(--border)] bg-[var(--surface)] p-2">
          <label className="flex items-center gap-2">
            <span className="font-semibold">Inspect</span>
            <select className="min-w-0 flex-1 rounded border border-[var(--border)] bg-[var(--surface-2)] p-1"
              value={active.id} onChange={event => {
                const region = regions.find(r => r.id === event.target.value);
                if (region) select(region);
              }}>
              {stages.map(({ label, items }) => (
                <optgroup key={label} label={label}>
                  {items.map(r => <option key={r.id} value={r.id}>{hexOffset(r.start)} · {r.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <div className="font-mono text-[var(--muted)]">{hexOffset(active.start)}–{hexOffset(active.end)} · {active.summary}</div>
          {element && (
            <div className="flex flex-wrap gap-1">
              {element.fields?.map(field => {
                const offset = field.offset!;
                const hot = selectedByte >= offset && selectedByte < offset + field.length!;
                return (
                  <button key={field.key} type="button" aria-pressed={hot} onClick={() => select(element, offset)}
                    className="min-w-0 max-w-full rounded border px-2 py-1 text-left"
                    style={buttonStyle(element, hot)}>
                    <span className="block text-[var(--muted)]">{field.key}</span>
                    <span className="block truncate font-mono">{field.value}</span>
                  </button>
                );
              })}
            </div>
          )}
          {element?.sensitive && (
            <details key={element.id + element.value} className="break-all">
              <summary className="cursor-pointer">Reveal identifying value</summary>
              <span className="font-mono">{element.value}</span>
            </details>
          )}
        </section>
      ) : <p className="text-[var(--muted)]">{parsed.summary}</p>}
    </div>
  );
}
