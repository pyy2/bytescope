import type { SampleFixture } from '../../core/types';
import { BLOCK_SIZE, CARD_SIZE } from './parser';

function valueCard(keyword: string, value: string, comment?: string) {
  const field = value.startsWith("'") ? value : value.padStart(20);
  return keyword.padEnd(8) + '= ' + field + (comment ? ' / ' + comment : '');
}

function buildExposure(): Uint8Array {
  const width = 16;
  const height = 12;
  const bytes = new Uint8Array(2 * BLOCK_SIZE);
  bytes.fill(0x20, 0, BLOCK_SIZE);
  const cards = [
    valueCard('SIMPLE', 'T', 'conforms to the FITS standard'),
    valueCard('BITPIX', '16', 'signed detector counts'),
    valueCard('NAXIS', '2'),
    valueCard('NAXIS1', String(width), 'columns'),
    valueCard('NAXIS2', String(height), 'rows'),
    valueCard('OBJECT', "'Double star'"),
    valueCard('FILTER', "'H-alpha'"),
    valueCard('EXPTIME', '30.0', 'seconds'),
    valueCard('BUNIT', "'adu     '"),
    'HISTORY Synthetic narrowband exposure with two point sources.',
    'END',
  ];
  cards.forEach((card, i) => {
    for (let j = 0; j < card.length; j++) bytes[i * CARD_SIZE + j] = card.charCodeAt(j);
  });
  const view = new DataView(bytes.buffer);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const primary = 2400 * Math.exp(-((x - 6) ** 2 + (y - 6) ** 2) / 3);
      const companion = 1200 * Math.exp(-((x - 10) ** 2 + (y - 4) ** 2) / 2);
      const counts = Math.round(100 + x + primary + companion);
      view.setInt16(BLOCK_SIZE + 2 * (y * width + x), counts);
    }
  }
  return bytes;
}

function buildInterruptedExposure(): Uint8Array {
  const bytes = buildExposure();
  bytes[11 * CARD_SIZE] = 0;
  return bytes.subarray(0, BLOCK_SIZE + 235);
}

export const fitsSamples: SampleFixture[] = [
  {
    id: 'double-star', name: 'Double-star exposure', fileName: 'double-star.fits',
    description: 'A synthetic 16 × 12 CCD image of two stars in a 30-second H-alpha exposure.',
    build: buildExposure,
  },
  {
    id: 'interrupted-readout', name: 'Interrupted readout', fileName: 'partial-readout.fit',
    description: 'A non-space byte follows END, and the readout stops halfway through a detector sample.',
    build: buildInterruptedExposure,
  },
];
