import type { ByteRegion, ColorIndex, LensProps } from '../../core/types';
import { formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import type { SevenZData } from './parser';

const fieldColors: ColorIndex[] = [1, 2, 4, 6, 5, 3];

export function SevenZLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const data = parsed.data as SevenZData;
  const signature = parsed.regions.find(region => region.id === 'signature');
  const next = parsed.regions.find(region => region.id === 'next');
  const byte = selection.activeBytes[0] ?? selection.hoverByte;
  const includesByte = (start: number, end: number) => byte != null && start <= byte && byte <= end;
  const selected = (region: ByteRegion) =>
    selection.regionId === region.id || includesByte(region.start, region.end);
  const select = (id: string, start: number, size = 1) =>
    onSelect({ regionId: id, activeBytes: Array.from({ length: size }, (_, i) => start + i) });

  if (!signature) return <p className="text-xs text-[var(--muted)]">{parsed.summary}</p>;

  const fields = signature.fields ?? [];
  const activeField = fields.find(f => includesByte(f.offset!, f.offset! + f.length! - 1));
  const checks = [
    { name: 'StartHeaderCRC', range: 'SignatureHeader bytes 12–31', offset: 8, check: data.startCRC },
    { name: 'NextHeaderCRC', range: data.nextStart + ' + ' + data.nextSize + ' bytes', offset: 28, check: data.nextCRC },
  ];
  return (
    <section aria-label="7-Zip archive lens" className="space-y-4 text-xs text-[var(--text)]">
      <div>
        <div className="mb-2 flex items-baseline justify-between gap-2">
          <h3 className="font-semibold">Archive layout</h3>
          <span className="font-mono text-[var(--muted)]">{formatByteSize(bytes.length)}</span>
        </div>
        <div className="flex flex-wrap gap-1" aria-label="Archive regions">
          {parsed.regions.map(region => {
            const color = regionColorVar(region.colorIndex);
            const hot = selected(region);
            return (
              <button key={region.id} type="button" aria-pressed={hot}
                className="min-w-20 flex-1 rounded border px-2 py-1.5 text-left"
                style={{
                  borderTop: '3px solid ' + color,
                  borderColor: hot ? 'var(--accent)' : undefined,
                  backgroundColor: `color-mix(in oklab, ${color} ${hot ? 24 : 9}%, var(--surface))`,
                }}
                onClick={() => select(region.id, region.start)}>
                <span className="block font-medium">{region.name}</span>
                <span className="font-mono text-[var(--muted)]">{hexOffset(region.start)}–{hexOffset(region.end)}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="rounded border border-[var(--border)] bg-[var(--surface)] p-3">
        <div className="flex flex-wrap justify-between gap-1">
          <h3 className="font-semibold">SignatureHeader</h3>
          <span className="font-mono text-[var(--muted)]">{data.version && 'v' + data.version + ' · '}32 bytes</span>
        </div>
        <svg viewBox="0 0 434 54" aria-label="SignatureHeader byte map" className="my-2 w-full font-mono">
          {[0, 16].map((base, row) => (
            <text key={base} x="0" y={18 + 26 * row} fontSize="10" fill="var(--muted)">{hex2(base)}</text>
          ))}
          {Array.from({ length: signature.end + 1 }, (_, offset) => {
            const index = fields.findIndex(f => offset >= f.offset! && offset < f.offset! + f.length!);
            const field = fields[index];
            const x = 21 + (offset % 16) * 26;
            const y = 3 + Math.floor(offset / 16) * 26;
            const hot = field ? field === activeField : byte === offset;
            const color = regionColorVar(fieldColors[index] ?? 8);
            const choose = () => select('signature', field?.offset ?? offset, field?.length ?? 1);
            return (
              <g key={offset} role="button" tabIndex={offset === (field?.offset ?? offset) ? 0 : -1}
                aria-label={`${field?.key ?? 'Partial field'} at ${hexOffset(offset)}`} aria-pressed={hot}
                className="cursor-pointer" onClick={choose}
                onKeyDown={event => {
                  if (event.key === 'Enter' || event.key === ' ') {
                    event.preventDefault();
                    choose();
                  }
                }}>
                <title>{field ? field.key + ' = ' + field.value : 'Incomplete field'}</title>
                <rect x={x} y={y} width="22" height="21" rx="3"
                  stroke={hot ? 'var(--accent)' : color} strokeWidth={hot ? 2 : 0.7}
                  fill={`color-mix(in oklab, ${color} ${hot ? 35 : 16}%, var(--surface))`} />
                <text x={x + 11} y={y + 14} fontSize="11" textAnchor="middle" fill="var(--text)">
                  {hex2(bytes[offset])}
                </text>
              </g>
            );
          })}
        </svg>
        <div className="flex flex-wrap gap-1.5">
          {fields.map((field, i) => (
            <button key={field.key} type="button" aria-pressed={field === activeField}
              className="rounded border bg-[var(--surface-2)] px-2 py-1"
              style={{ borderColor: field === activeField ? 'var(--accent)' : 'var(--border)' }}
              onClick={() => select('signature', field.offset!, field.length!)}>
              <span style={{ color: regionColorVar(fieldColors[i]) }} aria-hidden="true">● </span>
              {field.key}
            </button>
          ))}
        </div>
        {activeField && <p className="mt-2 break-all font-mono">{activeField.key} = {activeField.value}</p>}
      </div>

      {data.nextSize !== undefined && (
        <div className="flex flex-wrap items-center gap-2 rounded border border-[var(--border)] px-3 py-2">
          <span className="text-[var(--muted)]">Next header address</span>
          <span className="break-all font-mono">32 + {data.nextOffset} = {data.nextStart}</span>
          {next && (
            <button type="button" className="ml-auto text-[var(--accent)] underline"
              onClick={() => select(next.id, next.start)}>Go to header →</button>
          )}
        </div>
      )}

      <div className="grid gap-2 sm:grid-cols-2">
        {checks.map(({ name, range, offset, check }) => {
          if (!check) return null;
          const status = check.calculated === undefined ? 'Incomplete' :
            check.stored === check.calculated ? 'Verified' : 'Mismatch';
          return (
            <button key={name} type="button" aria-pressed={includesByte(offset, offset + 3)}
              className="rounded border bg-[var(--surface-2)] p-2 text-left"
              style={{ borderColor: includesByte(offset, offset + 3) ? 'var(--accent)' : 'var(--border)' }}
              onClick={() => select('signature', offset, 4)}>
              <span className="flex flex-wrap justify-between gap-1">
                <strong>{name}</strong>
                <span className="font-medium">{status}</span>
              </span>
              <span className="my-1 block text-[var(--muted)]">{range}</span>
              <span className="block font-mono">Stored {hexOffset(check.stored, 8)}</span>
              {check.calculated !== undefined &&
                <span className="block font-mono">Computed {hexOffset(check.calculated, 8)}</span>}
            </button>
          );
        })}
      </div>

      {next && (
        <div>
          <h3 className="mb-2 font-semibold">{data.kind ?? 'Next header'} properties</h3>
          <ol className="max-h-72 space-y-1 overflow-auto">
            {next.children?.map(record => {
              const id = record.fields![0];
              const hot = selected(record);
              return (
                <li key={record.id}>
                  <button type="button" aria-pressed={hot}
                    className="flex w-full flex-wrap items-baseline gap-x-2 rounded border px-2 py-1 text-left"
                    style={{
                      borderColor: hot ? 'var(--accent)' : 'var(--border)',
                      backgroundColor: hot ? 'color-mix(in oklab, var(--c3) 20%, var(--surface))' : 'var(--surface)',
                    }}
                    onClick={() => select(record.id, record.start, id.length)}>
                    <span className="font-mono text-[var(--muted)]">{hexOffset(record.start)}</span>
                    <span className="rounded bg-[var(--surface-2)] px-1 font-mono">{id.value}</span>
                    <strong>{record.name}</strong>
                    <span className="ml-auto break-all text-[var(--muted)]">{record.summary}</span>
                  </button>
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
