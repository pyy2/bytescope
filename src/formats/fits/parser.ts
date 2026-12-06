import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';

export const CARD_SIZE = 80;
export const BLOCK_SIZE = 2880;
export const CARDS_PER_BLOCK = BLOCK_SIZE / CARD_SIZE;
const HEADER_CARD_LIMIT = 8192;
const magic = 'SIMPLE  =';

export const pixelTypes = new Map([
  [8, 'Unsigned 8-bit'],
  [16, 'Signed 16-bit'],
  [32, 'Signed 32-bit'],
  [64, 'Signed 64-bit'],
  [-32, '32-bit float'],
  [-64, '64-bit float'],
]);

export function detectFits(bytes: Uint8Array, _fileName?: string): boolean {
  for (let i = 0; i < magic.length; i++) {
    if (bytes[i] !== magic.charCodeAt(i)) return false;
  }
  return true;
}

export interface FitsCard {
  id: string;
  start: number;
  end: number;
  keyword: string;
  image: string;
  value: string;
  comment: string;
}

export interface FitsArray {
  bitpix: number;
  axes: number[];
  start: number;
  declaredBytes: number;
  availablePixels: number;
}

export interface FitsData {
  cards: FitsCard[];
  array?: FitsArray;
}

// Preserve 64-bit integer values even when they exceed JavaScript's safe integer range.
export function readPixel(view: DataView, array: FitsArray, index: number): number | bigint {
  const offset = array.start + index * Math.abs(array.bitpix) / 8;
  switch (array.bitpix) {
    case 8: return view.getUint8(offset);
    case 16: return view.getInt16(offset);
    case 32: return view.getInt32(offset);
    case 64: return view.getBigInt64(offset);
    case -32: return view.getFloat32(offset);
    default: return view.getFloat64(offset);
  }
}

function readCard(bytes: Uint8Array, start: number): FitsCard {
  const end = Math.min(start + CARD_SIZE, bytes.length) - 1;
  const image = String.fromCharCode(...bytes.subarray(start, end + 1));
  const keyword = image.slice(0, 8).trimEnd();
  let value = '';
  let comment = '';
  if (image.slice(8, 10) === '= ') {
    // A slash inside a quoted FITS string is data. Two adjacent quotes
    // inside that string encode an apostrophe and leave us in the string.
    let quoted = false;
    let split = 10;
    for (; split < image.length; split++) {
      if (image[split] === "'") quoted = !quoted;
      if (image[split] === '/' && !quoted) break;
    }
    value = image.slice(10, split).trim();
    comment = image.slice(split + 1).trim();
  } else {
    comment = image.slice(8).trim();
  }
  return { id: `card-${start}`, start, end, keyword, image, value, comment };
}

function cardRegion(card: FitsCard): ByteRegion {
  const fields: DecodedField[] = [{
    key: 'Keyword',
    value: card.keyword || '(blank)',
    offset: card.start,
    length: Math.min(card.image.length, 8),
  }];
  if (card.value) {
    fields.push({
      key: 'Value',
      value: card.value,
      offset: card.start + card.image.indexOf(card.value, 10),
      length: card.value.length,
    });
  }
  if (card.comment) fields.push({ key: 'Comment', value: card.comment });
  return {
    id: card.id, start: card.start, end: card.end,
    name: card.keyword || 'Blank card',
    colorIndex: card.keyword === 'END' ? 4 : 2,
    category: 'metadata', fields,
    summary: card.image.trimEnd() || 'Blank header card',
  };
}

type Report = (code: string, message: string, start: number, end: number,
  severity?: FormatDiagnostic['severity']) => void;

function arrayLayout(cards: FitsCard[], start: number, length: number, report: Report): FitsArray | undefined {
  const byKey = new Map<string, FitsCard>();
  for (const card of cards) {
    if (byKey.has(card.keyword) && /^(SIMPLE|BITPIX|NAXIS\d*)$/.test(card.keyword)) {
      report('DUPLICATE_KEY', `Repeated ${card.keyword} keyword makes the layout ambiguous.`, card.start, card.end);
      return;
    }
    byKey.set(card.keyword, card);
  }
  const endCard = cards[cards.length - 1];
  function integer(key: string, position: number): number | undefined {
    const card = byKey.get(key);
    if (!card) {
      report('MISSING_KEY', `Missing mandatory ${key} before END.`, endCard.start, endCard.end);
      return;
    }
    if (cards[position] !== card) {
      report('CARD_ORDER', `${key} belongs in card ${position + 1}.`, card.start, card.end, 'warning');
    }
    const value = Number(card.value);
    if (!/^[+-]?\d+$/.test(card.value) || !Number.isSafeInteger(value)) {
      report('INVALID_INTEGER', `${key} needs an exactly representable integer.`, card.start, card.end);
      return;
    }
    return value;
  }

  const bitpix = integer('BITPIX', 1);
  const naxis = integer('NAXIS', 2);
  if (bitpix === undefined || naxis === undefined) return;
  if (!pixelTypes.has(bitpix)) {
    const card = byKey.get('BITPIX')!;
    report('INVALID_BITPIX', `Unknown BITPIX value ${bitpix}.`, card.start, card.end);
    return;
  }
  if (naxis < 0 || naxis > 999) {
    const card = byKey.get('NAXIS')!;
    report('INVALID_NAXIS', 'NAXIS must be between 0 and 999.', card.start, card.end);
    return;
  }
  const axes: number[] = [];
  for (let i = 1; i <= naxis; i++) {
    const key = `NAXIS${i}`;
    const axis = integer(key, i + 2);
    if (axis === undefined) return;
    if (axis < 0) {
      const card = byKey.get(key)!;
      report('INVALID_AXIS', `${key} has a negative length.`, card.start, card.end);
      return;
    }
    axes.push(axis);
  }

  const groups = byKey.get('GROUPS');
  if (groups?.value === 'T') {
    report('RANDOM_GROUPS', 'Random-groups primary data use a different layout from an image.', groups.start, groups.end, 'info');
    return;
  }
  const pixelBytes = Math.abs(bitpix) / 8;
  let declaredBytes = axes.length && !axes.includes(0) ? pixelBytes : 0;
  for (const [i, axis] of axes.entries()) {
    declaredBytes *= axis;
    if (!Number.isSafeInteger(declaredBytes + start)) {
      const card = byKey.get(`NAXIS${i + 1}`)!;
      report('ARRAY_TOO_LARGE', 'The declared dimensions exceed the addressable byte range.', card.start, card.end);
      return;
    }
  }
  const availableBytes = Math.min(declaredBytes, Math.max(0, length - start));
  return { bitpix, axes, start, declaredBytes, availablePixels: Math.floor(availableBytes / pixelBytes) };
}

export function parseFits(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const cards: FitsCard[] = [];
  const data: FitsData = { cards };
  const size = bytes.length;
  const report: Report = (code, message, start, end, severity = 'error') => {
    diagnostics.push({ code, message, severity, ...(size ? { start, end } : {}) });
  };
  function add(region: ByteRegion) {
    if (region.start <= region.end) regions.push(region);
  }
  function padding(start: number, boundary: number, header: boolean) {
    const end = Math.min(size, boundary) - 1;
    const label = header ? 'Header padding' : 'Data padding';
    const fill = header ? 0x20 : 0;
    add({
      id: header ? 'header-pad' : 'data-pad',
      name: label, start, end, category: 'padding', colorIndex: 7,
      summary: `${header ? 'Space' : 'Zero'} fill to the next 2880-byte boundary.`,
    });
    for (let i = start; i <= end; i++) {
      if (bytes[i] !== fill) {
        report('BAD_PADDING', `${label} contains an unexpected byte (expected ${fill}).`, i, i, 'warning');
        break;
      }
    }
    if (size < boundary) {
      report('SHORT_BLOCK', `${label} ends ${boundary - size} bytes before the block boundary.`, size - 1, size - 1);
    }
  }

  if (!detectFits(bytes)) {
    report('BAD_MAGIC', 'Expected a SIMPLE  = card at byte zero.', 0, Math.min(size, magic.length) - 1);
  } else {
    let pos = 0;
    let foundEnd = false;
    while (pos < size && cards.length < HEADER_CARD_LIMIT) {
      const card = readCard(bytes, pos);
      cards.push(card);
      pos = card.end + 1;
      const invalid = card.image.search(/[^\x20-\x7e]/);
      if (invalid >= 0) {
        report('NON_ASCII_CARD', 'Header card contains a non-printable byte.', card.start + invalid, card.start + invalid);
      }
      if (card.image.length < CARD_SIZE) {
        report('SHORT_CARD', 'Incomplete 80-byte header card.', card.start, card.end);
        break;
      }
      if (card.start === 0 && card.value !== 'T') {
        report('SIMPLE_VALUE', 'SIMPLE does not declare a conforming FITS file.', card.start, card.end, 'warning');
      }
      if (card.keyword === 'END') {
        foundEnd = true;
        const extra = card.image.slice(3).search(/[^ ]/);
        if (extra >= 0) report('BAD_END', 'END must be followed by spaces.', card.start + 3 + extra, card.end);
        break;
      }
    }
    add({
      id: 'cards', name: 'Primary header cards', start: 0, end: pos - 1,
      category: 'header', colorIndex: 2, summary: `${cards.length} card images`,
      children: cards.map(cardRegion),
    });
    if (!foundEnd) {
      if (pos < size) {
        report('HEADER_LIMIT', `Stopped after ${HEADER_CARD_LIMIT} cards without END.`, pos, size - 1, 'warning');
      } else {
        report('MISSING_END', 'Primary header ends before a complete END card.', pos - 1, pos - 1);
      }
    } else {
      const dataStart = Math.ceil(pos / BLOCK_SIZE) * BLOCK_SIZE;
      padding(pos, dataStart, true);
      const array = arrayLayout(cards, dataStart, size, report);
      data.array = array;
      if (array) {
        const dataEnd = dataStart + array.declaredBytes;
        add({
          id: 'array', name: 'Primary data array', start: dataStart, end: Math.min(size, dataEnd) - 1,
          category: 'payload', colorIndex: 5,
          summary: `${pixelTypes.get(array.bitpix)} · ${array.axes.join(' × ')} · big-endian`,
        });
        if (size >= dataStart && size < dataEnd) {
          report('SHORT_ARRAY', `Primary array declares ${array.declaredBytes} bytes, found ${size - dataStart}.`,
            Math.min(dataStart, size - 1), size - 1);
        }
        if (size >= dataEnd) {
          const nextHdu = Math.ceil(dataEnd / BLOCK_SIZE) * BLOCK_SIZE;
          padding(dataEnd, nextHdu, false);
          add({
            id: 'remainder', name: 'Following records', start: nextHdu, end: size - 1,
            category: 'trailer', colorIndex: 8, summary: 'Records following the primary HDU.',
          });
          if (size % BLOCK_SIZE !== 0 && size > nextHdu) {
            report('SHORT_RECORD', 'Following records end in a partial FITS block.',
              Math.floor(size / BLOCK_SIZE) * BLOCK_SIZE, size - 1);
          }
        }
      } else {
        add({
          id: 'undecoded', name: 'Undecoded data', start: dataStart, end: size - 1,
          category: 'payload', colorIndex: 8, summary: 'Primary array layout is unavailable.',
        });
      }
    }
  }

  const shape = data.array?.axes.join(' × ');
  return {
    formatId: 'fits', formatName: 'NASA FITS Data',
    summary: shape ? `${shape} primary array · BITPIX ${data.array?.bitpix}` : `FITS primary HDU · ${cards.length} header cards`,
    regions, diagnostics, data,
    bloat: regions.map(r => ({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id })),
  };
}
