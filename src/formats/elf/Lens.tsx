import type { LensProps } from '../../core/types';

export function ElfLens({ bytes, parsed, selection, onSelect }: LensProps) {
  const lanes = [
    { title: 'ELF identification', prefix: 'header' },
    { title: 'Program headers & segment mappings', prefix: 'ph-' },
    { title: 'Section headers & file contents', prefix: 'sh-' },
  ];
  return (
    <div className="space-y-4 text-xs" style={{ color: 'var(--text)' }}>
      <strong>{parsed.summary}</strong>
      {lanes.map(({ title, prefix }) => {
        const rows = parsed.regions.filter(region => region.id.startsWith(prefix));
        if (!rows.length) return null;
        return (
          <section key={prefix}>
            <h3 className="mb-2 font-semibold">{title}</h3>
            <div className="max-h-72 overflow-auto space-y-1">
              {rows.map(region => {
                const contains = (offset: number) => offset >= region.start && offset <= region.end;
                const active = selection.regionId === region.id ||
                  (!selection.regionId && selection.activeBytes.some(contains));
                const hover = selection.hoverByte !== null && contains(selection.hoverByte);
                const color = 'var(--c' + region.colorIndex + ')';
                return (
                  <button key={region.id} type="button" aria-pressed={active}
                    className="block w-full rounded border p-2 text-left"
                    style={{
                      borderColor: active || hover ? 'var(--accent)' : 'var(--border)',
                      background: active ? 'color-mix(in oklab, var(--accent) 18%, var(--surface))' : 'var(--surface)',
                    }}
                    onClick={() => onSelect({ regionId: region.id, activeBytes: [region.start] })}>
                    <span className="flex justify-between gap-2">
                      <b>{region.name}</b>
                      <span className="font-mono">{region.start.toString(16)}–{region.end.toString(16)}</span>
                    </span>
                    <svg viewBox="0 0 1000 6" preserveAspectRatio="none" className="my-1 h-2 w-full" aria-hidden="true">
                      <rect width="1000" height="6" fill="var(--surface-2)" />
                      <rect x={1000 * region.start / bytes.length} height="6" fill={color}
                        width={Math.max(1, 1000 * (region.end - region.start + 1) / bytes.length)} />
                    </svg>
                    <span style={{ color: 'var(--muted)' }}>
                      {region.id === 'header' && region.fields
                        ? region.fields.map(field => field.key + ' ' + field.value).join(' · ')
                        : region.summary}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
    </div>
  );
}
