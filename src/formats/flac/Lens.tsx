import { useEffect, useState } from 'react';
import type { ByteRegion, DecodedField, LensProps } from '../../core/types';
import { formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { FlacData, FrameHeader } from './parser';

const panel = 'rounded-lg border border-[var(--border)] bg-[var(--surface)]';
const muted = 'text-[var(--muted)]';
const control = 'rounded border border-[var(--border)] px-2 py-1 hover:border-[var(--accent)] disabled:opacity-40';

function tint(color: string, active: boolean) {
  return {
    background: `color-mix(in oklab, ${color} ${active ? 25 : 7}%, var(--surface))`,
    borderColor: active ? color : 'var(--border)',
  };
}

interface FieldGridProps {
  fields: DecodedField[];
  color: string;
  selection: LensProps['selection'];
  select: (start: number, length: number) => void;
}

function FieldGrid({ fields, color, selection, select }: FieldGridProps) {
  return (
    <div className="grid grid-cols-2 gap-1.5 max-h-64 overflow-y-auto">
      {fields.map(f => {
        const start = f.offset!;
        const length = f.length!;
        const active = selection.activeBytes.some(b => b >= start && b < start + length);
        return (
          <button key={f.key + start} type="button" aria-pressed={active}
            className="rounded border px-2 py-1.5 text-left min-w-0"
            style={tint(color, active)} onClick={() => select(start, length)}
            title={`${hexOffset(start)}–${hexOffset(start + length - 1)}`}>
            <span className={muted}>{f.key}</span>
            <span className="block break-all font-mono">{f.value || '(empty)'}</span>
          </button>
        );
      })}
    </div>
  );
}

function PicturePreview({ bytes, block, select }: {
  bytes: Uint8Array;
  block: ByteRegion;
  select: (start: number, length: number) => void;
}) {
  const mime = block.fields?.find(f => f.key === 'Media type')?.value;
  const image = block.fields?.find(f => f.key === 'Picture data');
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!image || !mime || !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime)
      || typeof URL.createObjectURL !== 'function') {
      setUrl(undefined);
      return;
    }
    const start = image.offset!;
    const blob = new Blob([bytes.slice(start, start + image.length!)], { type: mime });
    const preview = URL.createObjectURL(blob);
    setUrl(preview);
    return () => URL.revokeObjectURL(preview);
  }, [bytes, image, mime]);

  if (!url || !image) return null;
  return (
    <button type="button" onClick={() => select(image.offset!, image.length!)}
      className="flex w-full items-center gap-3 rounded bg-[var(--surface-2)] p-2 text-left">
      <img src={url} alt="" className="h-16 w-16 rounded object-contain" />
      <span>
        <strong className="block">Embedded picture</strong>
        <span className={muted}>{hexOffset(image.offset!)} · {formatByteSize(image.length!)}</span>
      </span>
    </button>
  );
}

interface HeaderInspectorProps {
  frames: FrameHeader[];
  index: number;
  bytes: Uint8Array;
  selection: LensProps['selection'];
  select: (region: ByteRegion, start?: number, length?: number) => void;
}

function HeaderInspector({ frames, index, bytes, selection, select }: HeaderInspectorProps) {
  const { region, storedCrc, computedCrc } = frames[index];
  const matches = storedCrc === computedCrc;
  const crcColor = matches ? 'var(--c3)' : 'var(--c1)';
  return (
    <section className={panel + ' p-3 space-y-2'} aria-label="Frame header inspector">
      <div className="flex flex-wrap justify-between items-center gap-2">
        <div>
          <h4 className="font-semibold">Frame header inspector</h4>
          <span className={muted + ' font-mono'}>{region.name} · {hexOffset(region.start)}</span>
        </div>
        <div className="flex items-center gap-2">
          <button className={control} type="button" aria-label="Previous header" disabled={index === 0}
            onClick={() => select(frames[index - 1].region)}>‹</button>
          <span className="font-mono">{index + 1} / {frames.length}</span>
          <button className={control} type="button" aria-label="Next header" disabled={index + 1 === frames.length}
            onClick={() => select(frames[index + 1].region)}>›</button>
        </div>
      </div>
      <div className="overflow-x-auto rounded bg-[var(--surface-2)] p-2">
        <div className="flex gap-1">
          {Array.from(bytes.subarray(region.start, region.end + 1), (byte, j) => {
            const address = region.start + j;
            const crc = address === region.end;
            const ink = crc ? crcColor : j < 2 ? 'var(--c2)' : 'var(--c6)';
            const active = selection.activeBytes.includes(address);
            return (
              <button type="button" key={address} aria-label={`Header byte ${hexOffset(address)}: ${hex2(byte)}`}
                aria-pressed={active} onClick={() => select(region, address)}
                className="min-w-9 flex-1 rounded border py-1 font-mono" style={tint(ink, active)}>
                <span>{hex2(byte)}</span>
                <svg viewBox="0 0 39 8" aria-hidden="true" className="w-full h-2 my-1">
                  {Array.from({ length: 8 }, (_, bit) => (
                    <rect key={bit} x={bit * 5} y={0} width={4} height={8}
                      fill={ink} opacity={byte & (128 >>> bit) ? 1 : 0.16} />
                  ))}
                </svg>
                <span className={muted}>{crc ? 'CRC' : '+' + j}</span>
              </button>
            );
          })}
        </div>
      </div>
      <button type="button" onClick={() => select(region, region.end)} className="w-full text-left rounded border p-2"
        style={tint(crcColor, selection.activeBytes.includes(region.end))}>
        <strong>CRC-8 {matches ? 'matches' : 'mismatch'}</strong>
        <span className="block font-mono">Stored {hex2(storedCrc)} · computed {hex2(computedCrc)} over {region.end - region.start} bytes</span>
      </button>
      <FieldGrid fields={region.fields!} color="var(--c6)" selection={selection}
        select={(start, length) => select(region, start, length)} />
    </section>
  );
}

export function FlacLens({ parsed, bytes, selection, onSelect }: LensProps) {
  const data = parsed.data as FlacData;
  const { frames, streamInfo: info, seekPoints } = data;
  const blocks = parsed.regions;
  const exactHeader = frames.findIndex(f => f.region.id === selection.regionId);
  const selected = blocks.find(b => b.id === selection.regionId);
  const offset = selection.activeBytes[0] ?? selection.hoverByte;
  let frameIndex = exactHeader;
  if (frameIndex < 0 && offset != null) {
    // A payload-byte selection belongs to the preceding inspected sync position.
    for (let i = 0; i < frames.length && frames[i].region.start <= offset; i++) frameIndex = i;
  }
  const displayedIndex = Math.max(frameIndex, 0);
  const block = exactHeader >= 0 ? blocks.find(b => b.id === 'audio')
    : selected ?? blocks.find(b => offset != null && b.start <= offset && b.end >= offset);
  const seekTargets = block?.name === 'SEEKTABLE' ? seekPoints.filter(p => p.regionId === block.id) : [];
  const headersByOffset = new Map(frames.map(f => [BigInt(f.region.start), f.region]));
  const color = regionColorVar(block?.colorIndex ?? 1);

  function select(region: ByteRegion, start = region.start, length = 1) {
    onSelect({
      regionId: region.id,
      activeBytes: Array.from({ length: Math.min(length, 32) }, (_, i) => start + i),
    });
  }

  return (
    <div className="space-y-3 text-xs text-[var(--text)]">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="font-semibold text-sm">FLAC stream map</h3>
        {info && <span className="font-mono">{info.sampleRate.toLocaleString()} Hz · {info.bitDepth}-bit · {info.channels} ch</span>}
      </div>

      {blocks.length > 0 ? (
        <section className={panel + ' p-2 space-y-2'} aria-label="File layout">
          <div className="flex h-3 rounded overflow-hidden bg-[var(--surface-2)]" aria-hidden="true">
            {blocks.map(b => (
              <span key={b.id} style={{
                width: `${100 * (b.end - b.start + 1) / bytes.length}%`,
                backgroundColor: regionColorVar(b.colorIndex), opacity: block?.id === b.id ? 1 : 0.55,
              }} />
            ))}
          </div>
          <nav aria-label="FLAC blocks" className="flex flex-wrap gap-1 max-h-32 overflow-y-auto">
            {blocks.map(b => (
              <button type="button" key={b.id} aria-pressed={block?.id === b.id}
                onClick={() => select(b)} className="rounded border px-2 py-1 font-mono"
                style={tint(regionColorVar(b.colorIndex), block?.id === b.id)}>
                {b.name}
              </button>
            ))}
          </nav>
          {block && (
            <div className="space-y-2 pt-2 border-t border-[var(--border)]">
              <div className="flex flex-wrap items-baseline justify-between gap-1">
                <strong>{block.summary}</strong>
                <span className={muted + ' font-mono'}>{hexOffset(block.start)} · {formatByteSize(block.end - block.start + 1)}</span>
              </div>
              {block.name === 'PICTURE' && (
                <PicturePreview key={block.id} bytes={bytes} block={block}
                  select={(start, length) => select(block, start, length)} />
              )}
              {block.fields && (
                <FieldGrid fields={block.fields} color={color} selection={selection}
                  select={(start, length) => select(block, start, length)} />
              )}
              {seekTargets.length > 0 && (
                <div className="flex flex-wrap gap-1 max-h-24 overflow-y-auto">
                  {seekTargets.map(p => {
                    const address = BigInt(data.audioStart ?? 0) + p.relativeOffset;
                    const target = headersByOffset.get(address);
                    return (
                      <button type="button" key={p.start} className={control} disabled={!target}
                        onClick={() => target && select(target)}>
                        Sample {p.sample.toString()} → {target ? hexOffset(target.start) : 'unresolved'}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </section>
      ) : <p className={muted}>The FLAC stream marker is missing or incomplete.</p>}

      {frames.length > 0 && <HeaderInspector frames={frames} index={displayedIndex}
        bytes={bytes} selection={selection} select={select} />}
    </div>
  );
}
