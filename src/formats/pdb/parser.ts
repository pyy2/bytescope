import type {
  BloatSlice, ByteRegion, ColorIndex, DecodedField, FormatDiagnostic, ParsedFile,
} from '../../core/types';

export interface PdbAtom {
  region: ByteRegion;
  serial: number | null;
  name: string;
  altLoc: string;
  element: string;
  position: [number, number, number] | null;
}

export interface PdbResidue {
  name: string;
  sequence: number | null;
  insertion: string;
  atoms: PdbAtom[];
  alpha: PdbAtom | null;
}

export interface PdbChain {
  chainId: string;
  model: string;
  segment: number;
  residues: PdbResidue[];
}

export interface PdbData {
  entryId: string;
  title: string;
  chains: PdbChain[];
  atomCount: number;
}

// A single-byte decoder keeps string indices aligned with the original columns.
const decoder = new TextDecoder('latin1');
const integer = /^[+-]?\d+$/;
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/;
const preamble = /^(?:TITLE |REMARK|MODEL |COMPND|SOURCE|KEYWDS|EXPDTA|AUTHOR|CRYST1|SEQRES)$/;

function lineEnd(bytes: Uint8Array, start: number, limit: number) {
  let end = start;
  while (end < limit && bytes[end] !== 10 && bytes[end] !== 13) end++;
  return end;
}

function nextLine(bytes: Uint8Array, end: number) {
  if (bytes[end] === 13 && bytes[end + 1] === 10) return end + 2;
  return Math.min(bytes.length, end + 1);
}

export function detectPdb(bytes: Uint8Array, fileName?: string): boolean {
  const named = /\.(pdb|ent)$/i.test(fileName ?? '');
  const limit = Math.min(bytes.length, 8192);
  let offset = 0;
  while (offset < limit) {
    const end = lineEnd(bytes, offset, limit);
    if (end - offset > 128) return false;
    const line = decoder.decode(bytes.subarray(offset, end));
    if (/[^\x20-\x7e]/.test(line)) return false;
    const tag = line.slice(0, 6);
    if (tag === 'HEADER' && line.slice(6, 10) === '    ') {
      const hasId = /^[A-Za-z0-9]{4}$/.test(line.slice(62, 66));
      const hasDate = /^\d{2}-[A-Z]{3}-\d{2}$/.test(line.slice(50, 59));
      if (hasId || hasDate || (named && line.slice(10, 50).trim())) return true;
    } else if (tag === 'ATOM  ' || tag === 'HETATM') {
      return line.length >= 54
        && integer.test(line.slice(6, 11).trim())
        && line[11] === ' ' && Boolean(line.slice(12, 16).trim())
        && Boolean(line.slice(17, 20).trim()) && integer.test(line.slice(22, 26).trim())
        && [30, 38, 46].every(start => decimal.test(line.slice(start, start + 8).trim()));
    } else if (line.trim() && !preamble.test(tag)) {
      return false;
    }
    offset = nextLine(bytes, end);
  }
  return false;
}

const styles: Record<string, [ByteRegion['category'], ColorIndex]> = {
  HEADER: ['header', 1],
  TITLE: ['metadata', 2],
  ATOM: ['payload', 3],
  HETATM: ['payload', 4],
  CONECT: ['index', 5],
  END: ['trailer', 6],
  TRAILING: ['trailer', 8],
};

function asNumber(value: string, pattern: RegExp) {
  return pattern.test(value) ? Number(value) : null;
}

export function parsePdb(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const budget = new Map<string, BloatSlice>();
  const data: PdbData = { entryId: '', title: '', chains: [], atomCount: 0 };
  const titles: string[] = [];
  const serials = new Set<number>();
  const references: DecodedField[] = [];
  const chainMap = new Map<string, { chain: PdbChain; residues: Map<string, PdbResidue> }>();
  const segments = new Map<string, number>();
  let model = '1';
  let modelIndex = 0;
  let lastChainId = '';
  let sawEnd = false;
  let offset = 0;
  let omitted = 0;

  function warn(code: string, message: string, start?: number, end?: number) {
    if (diagnostics.length < 256) diagnostics.push({ severity: 'warning', code, message, start, end });
    else omitted++;
  }

  function addRegion(tag: string, region: ByteRegion) {
    regions.push(region);
    const label = Object.hasOwn(styles, tag) ? tag : 'Other records';
    const slice = budget.get(label) ?? {
      label, bytes: 0, colorIndex: region.colorIndex, regionId: region.id,
    };
    slice.bytes += region.end - region.start + 1;
    budget.set(label, slice);
  }

  while (offset < bytes.length) {
    if (sawEnd || regions.length >= 100_000) {
      const end = bytes.length - 1;
      if (sawEnd) {
        let first = offset;
        while (first <= end && [9, 10, 13, 32].includes(bytes[first])) first++;
        if (first <= end) warn('DATA_AFTER_END', 'Additional data follows the END record.', first, end);
      } else {
        warn('RECORD_LIMIT', 'Record detail stops after 100,000 records.', offset, end);
      }
      addRegion('TRAILING', {
        id: `pdb-${offset}`, name: sawEnd ? 'After END' : 'Remaining records',
        start: offset, end, colorIndex: 8, category: 'trailer',
        summary: `${bytes.length - offset} remaining bytes.`,
      });
      break;
    }

    const end = lineEnd(bytes, offset, bytes.length);
    const next = nextLine(bytes, end);
    const line = decoder.decode(bytes.subarray(offset, Math.min(end, offset + 80)));
    const tag = line.slice(0, 6).trimEnd();
    const fields: DecodedField[] = [];
    const [category, colorIndex] = Object.hasOwn(styles, tag) ? styles[tag] : ['metadata', 7] as const;
    const region: ByteRegion = {
      id: `pdb-${offset}`, start: offset, end: next - 1, category, colorIndex,
      name: tag || 'Blank line', summary: line.slice(6).trim() || 'PDB record.', fields,
    };
    // Column numbers here are 1-based and inclusive, as in the wwPDB tables.
    function field(key: string, first: number, last: number) {
      const part = line.slice(first - 1, last);
      const value = part.trim();
      if (part.length) fields.push({ key, value, offset: offset + first - 1, length: part.length });
      return value;
    }
    function fieldWarning(code: string, message: string, first: number, last: number) {
      const availableEnd = Math.max(offset, end - 1);
      warn(code, message, Math.min(offset + first - 1, availableEnd), Math.min(offset + last - 1, availableEnd));
    }
    function numeric(key: string, first: number, last: number, pattern: RegExp) {
      const raw = field(key, first, last);
      if (line.length < last) return null;
      const value = asNumber(raw, pattern);
      if (value === null) {
        fieldWarning('INVALID_NUMBER', `${tag} has an invalid ${key} field.`, first, last);
      }
      return value;
    }
    field('Record', 1, 6);

    if (tag === 'HEADER') {
      const classification = field('Classification', 11, 50);
      field('Deposition date', 51, 59);
      data.entryId = field('Entry ID', 63, 66);
      region.summary = [data.entryId, classification].filter(Boolean).join(' · ');
    } else if (tag === 'TITLE') {
      field('Continuation', 9, 10);
      const title = field('Title', 11, 80);
      titles.push(title);
      region.summary = title;
    } else if (tag === 'MODEL') {
      modelIndex++;
      model = field('Model serial', 11, 14) || String(modelIndex);
      segments.clear();
    } else if (tag === 'TER') {
      const chainId = line.length >= 22 ? line[21].trim() : lastChainId;
      segments.set(chainId, (segments.get(chainId) ?? 1) + 1);
    } else if (tag === 'ATOM' || tag === 'HETATM') {
      if (line.length < 54) fieldWarning('SHORT_ATOM', `${tag} ends before the final coordinate column (54).`, 1, 54);
      const serial = numeric('Serial', 7, 11, integer);
      const name = field('Atom name', 13, 16);
      const altLoc = field('Alternate location', 17, 17);
      const residueName = field('Residue name', 18, 20);
      const chainId = field('Chain ID', 22, 22);
      const sequence = numeric('Residue sequence', 23, 26, integer);
      const insertion = field('Insertion code', 27, 27);
      const x = numeric('X', 31, 38, decimal);
      const y = numeric('Y', 39, 46, decimal);
      const z = numeric('Z', 47, 54, decimal);
      field('Occupancy', 55, 60);
      field('Temperature factor', 61, 66);
      const element = field('Element', 77, 78);
      field('Charge', 79, 80);
      const atom: PdbAtom = {
        region, serial, name, altLoc, element,
        position: x !== null && y !== null && z !== null ? [x, y, z] : null,
      };
      region.name = `${tag} ${serial ?? '?'} · ${name}`;
      region.summary = `${residueName} ${sequence ?? '?'}${insertion} · Chain ${chainId || '(blank)'} · Model ${model}`;
      if (serial !== null) serials.add(serial);
      data.atomCount++;
      lastChainId = chainId;
      const segment = segments.get(chainId) ?? 1;
      const chainKey = `${modelIndex}/${segment}/${chainId}`;
      let group = chainMap.get(chainKey);
      if (!group) {
        const chain: PdbChain = { chainId, model, segment, residues: [] };
        group = { chain, residues: new Map() };
        data.chains.push(chain);
        chainMap.set(chainKey, group);
      }
      const residueKey = `${sequence}/${insertion}/${residueName}`;
      let residue = group.residues.get(residueKey);
      if (!residue) {
        residue = { sequence, insertion, name: residueName, atoms: [], alpha: null };
        group.residues.set(residueKey, residue);
        group.chain.residues.push(residue);
      }
      residue.atoms.push(atom);
      // Prefer the primary conformer. Calcium ions also use the atom name CA.
      if (tag === 'ATOM' && name === 'CA' && (!element || element === 'C') && atom.position) {
        if (!residue.alpha || (!altLoc && residue.alpha.altLoc) || (altLoc === 'A' && residue.alpha.altLoc > 'A')) {
          residue.alpha = atom;
        }
      }
    } else if (tag === 'CONECT') {
      let partners = 0;
      for (let first = 7; first <= 27; first += 5) {
        const source = first === 7;
        if (!source && !line.slice(first - 1, first + 4).trim()) continue;
        const serial = numeric(source ? 'Source serial' : 'Bonded serial', first, first + 4, integer);
        if (serial !== null) {
          references.push(fields[fields.length - 1]);
          if (!source) partners++;
        } else if (source && line.length < 11) {
          fieldWarning('SHORT_CONECT', 'CONECT is missing its source serial.', 7, 11);
        }
      }
      if (!partners) fieldWarning('EMPTY_CONECT', 'CONECT has no valid bonded atom serial.', 12, 31);
    } else if (tag === 'END') {
      sawEnd = true;
      region.summary = 'End of the structure entry.';
    }

    addRegion(tag, region);
    offset = next;
  }

  for (const reference of references) {
    if (!serials.has(Number(reference.value))) {
      const start = reference.offset!;
      warn('UNKNOWN_SERIAL', `CONECT references absent atom ${reference.value}.`, start, start + reference.length! - 1);
    }
  }
  if (!bytes.length) warn('EMPTY_PDB', 'The file has no PDB records.');
  else if (!sawEnd && offset === bytes.length) warn('MISSING_END', 'The file ends without an END record.', offset - 1, offset - 1);
  if (omitted) diagnostics.push({ severity: 'info', code: 'MORE_WARNINGS', message: `${omitted} additional warnings omitted.` });
  data.title = titles.join(' ').trim();
  return {
    formatId: 'pdb', formatName: 'PDB Protein Structure',
    summary: [data.entryId, data.title, `${data.atomCount} atom records`].filter(Boolean).join(' · '),
    regions, diagnostics, bloat: [...budget.values()], data,
  };
}
