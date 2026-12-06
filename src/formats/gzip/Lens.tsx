import type { ReactNode } from 'react';
import type { ByteRegion, LensProps } from '../../core/types';
import { formatByteSize, hex2, hexOffset, regionColorVar } from '../../core/rangeIndex';
import { flagNames, type Member } from './parser';

const shortNames: Record<string, string> = {
  Signature: 'ID', Method: 'CM', Flags: 'FLG', Modified: 'MTIME', 'Extra flags': 'XFL', OS: 'OS',
};
const optionNames = ['', 'Header CRC16', 'XLEN', 'Original name', 'Comment'];
const bitLabels = ['TEXT', 'HCRC', 'EXTRA', 'NAME', 'COMM', 'RSV5', 'RSV6', 'RSV7'];

export function Lens({ bytes, parsed, selection, onSelect }: LensProps) {
  const members = (parsed.data as { members: Member[] }).members;
  const focus = parsed.regions.find(r => r.id === selection.regionId)
    ?? parsed.regions.find(r => selection.activeBytes.some(b => b >= r.start && b <= r.end));
  const index = Math.max(0, members.findIndex(m => focus && m.regions.includes(focus)));
  const member = members[index];
  if (!member?.regions.length) return <p className="text-sm text-[var(--muted)]">No member bytes to inspect.</p>;
  const regions = member.regions;
  const base = member.start;
  const end = regions[regions.length - 1].end;
  const byName = (name: string) => regions.find(r => r.name === name);
  const flags = byName('Flags');
  const payload = byName('DEFLATE payload');
  const select = (region: ByteRegion) => onSelect({ regionId: region.id, activeBytes: [region.start] });
  const byte = selection.activeBytes[0] ?? payload?.start ?? base;
  const selectedBlock = member.blocks.find(b => Math.floor(b.startBit / 8) === byte)
    ?? member.blocks.find(b => byte * 8 >= b.startBit && byte * 8 <= b.endBit);
  const railX = (offset: number) => 8 + 496 * (offset - base) / (end - base + 1);

  function target(region: ByteRegion, children: ReactNode, label = region.name,
    offset = region.start, pressed = focus === region) {
    const activate = () => onSelect({ regionId: region.id, activeBytes: [offset] });
    return (
      <g key={label} role="button" tabIndex={0} aria-label={label} aria-pressed={pressed}
        className="cursor-pointer" onClick={activate} onKeyDown={event => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            activate();
          }
        }}>
        <title>{region.name} · {hexOffset(region.start)}–{hexOffset(region.end)} · {region.summary}</title>
        {children}
      </g>
    );
  }
  function paint(region: ByteRegion, enabled = true) {
    const color = regionColorVar(region.colorIndex);
    return {
      fill: `color-mix(in oklab, ${color} ${enabled ? '23%' : '4%'}, var(--surface-2))`,
      stroke: focus === region ? 'var(--accent)' : enabled ? color : 'var(--border)',
      strokeWidth: focus === region ? 2.5 : 1,
    };
  }
  return (
    <section className="space-y-2 text-xs text-[var(--text)]">
      <header className="flex items-center justify-between gap-2">
        <h3 className="font-semibold">GZIP member anatomy</h3>
        {members.length > 1 && <select aria-label="Inspect member" value={index}
          className="rounded border border-[var(--border)] bg-[var(--surface-2)] p-1"
          onChange={e => select(members[Number(e.target.value)].regions[0])}>
          {members.map((m, i) => <option value={i} key={m.start}>Member {i + 1} · {hexOffset(m.start)}</option>)}
        </select>}
      </header>
      <svg viewBox={`0 0 512 ${payload ? 333 : flags ? 184 : 110}`} width="100%"
        fill="var(--text)" fontFamily="monospace" fontSize="11" aria-label="Member byte layout and integrity checks">
        <text x="8" y="12">{hexOffset(base)}</text>
        <text x="504" y="12" textAnchor="end">{hexOffset(end)}</text>
        {regions.map(r => target(r,
          <rect x={railX(r.start)} y="19" width={railX(r.end + 1) - railX(r.start)} height="12" {...paint(r)} />,
          `Byte map · ${r.name}`))}
        <text x="8" y="53" fill="var(--muted)">Fixed header · 10 bytes</text>
        {regions.filter(r => shortNames[r.name]).map(r => {
          const x = 8 + (r.start - base) * 49.6;
          const width = (r.end - r.start + 1) * 49.6 - 3;
          return target(r, <>
            <rect x={x} y="61" width={width} height="43" rx="3" {...paint(r)} />
            <text x={x + width / 2} y="77" textAnchor="middle">{shortNames[r.name]}</text>
            <text x={x + width / 2} y="94" textAnchor="middle" fill="var(--muted)">
              {Array.from(bytes.subarray(r.start, r.end + 1), hex2).join(' ')}
            </text>
          </>);
        })}
        {flags && <>
          <path d="M180 105 v7 H8 v9" fill="none" stroke="var(--border)" />
          <text x="16" y="124" fill="var(--muted)">FLG · bit 7 → bit 0</text>
          {Array.from({ length: 8 }, (_, col) => {
            const bit = 7 - col;
            const enabled = Boolean(bytes[flags.start] & (1 << bit));
            const region = byName(optionNames[bit]) ?? flags;
            const x = 8 + col * 62;
            return target(region, <>
              <rect x={x} y="132" width="58" height="42" rx="3" {...paint(region, enabled)} />
              <text x={x + 29} y="149" textAnchor="middle" fontSize="14">{Number(enabled)}</text>
              <text x={x + 29} y="165" textAnchor="middle">{bitLabels[bit]}</text>
            </>, `${flagNames[bit]} · ${enabled ? 'set' : 'clear'}`);
          })}
        </>}
        {payload && <>
          <text x="8" y="194" fill="var(--muted)">
            {member.blockCount > 12 ? `First 12 of ${member.blockCount} blocks` : `DEFLATE blocks · ${member.blockCount}`}
          </text>
          {member.blocks.map((block, i) => {
            const step = 496 / member.blocks.length;
            const x = 8 + i * step;
            const width = step - 3;
            const selected = focus === payload && selectedBlock === block;
            const label = `Block ${i + 1} · ${block.kind} · bits ${block.startBit}–${block.endBit}`;
            return target(payload, <>
              <path d={`M${x} 202 h${width - 6} l6 12 -6 12 H${x} Z`} fill="var(--surface-2)"
                stroke={selected ? 'var(--accent)' : 'var(--c5)'} strokeWidth={selected ? 2.5 : 1} />
              <text x={x + width / 2} y="218" textAnchor="middle">
                {step > 100 ? `${i + 1} · ${block.kind}` : i + 1}
              </text>
            </>, label, Math.floor(block.startBit / 8), selected);
          })}
          <g transform="translate(0 50)">
            <path d="M228 232 H250 V209 H270 M250 232 V257 H270" stroke="var(--muted)" fill="none" />
            {target(payload, <>
              <rect x="8" y="199" width="220" height="66" rx="5" {...paint(payload)} />
              <text x="20" y="218" fontWeight="bold">DEFLATE · {formatByteSize(payload.end - payload.start + 1)}</text>
              <text x="20" y="237">{selectedBlock
                ? `${selectedBlock.kind} · BFINAL ${Number(selectedBlock.final)}` : payload.summary}</text>
              <text x="20" y="254" fill="var(--muted)">{payload.fields?.find(f => f.key === 'Output')?.value} decoded</text>
            </>)}
            {['CRC32', 'ISIZE'].map((name, i) => {
              const r = byName(name);
              const y = 188 + 48 * i;
              if (!r) return <text key={name} x="278" y={y + 24}>{name} incomplete</text>;
              const finding = parsed.diagnostics.find(d => d.start === r.start &&
                ['data-crc', 'isize', 'crc-limit'].includes(d.code));
              const status = finding?.code === 'crc-limit' ? 'unchecked' : finding ? 'mismatch' : 'verified';
              return target(r, <>
                <rect x="270" y={y} width="234" height="42" rx="4" {...paint(r)} />
                <text x="280" y={y + 16} fontWeight="bold">{name}</text>
                <text x="494" y={y + 16} textAnchor="end">{status}</text>
                <text x="280" y={y + 33} fill="var(--muted)">{r.summary}</text>
              </>);
            })}
          </g>
        </>}
      </svg>
      {focus && <p className="break-words border-t border-[var(--border)] pt-2">
        <span className="font-mono text-[var(--muted)]">{hexOffset(focus.start)}–{hexOffset(focus.end)}</span>
        {' · '}<strong>{focus.name}</strong>{' · '}{focus.summary}
      </p>}
    </section>
  );
}
