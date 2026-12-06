import type { FormatPlugin } from '../../core/types';
import { PdfLens } from './Lens';
import { detectPdf, parsePdf } from './parser';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'pdf',
  name: 'PDF Document',
  extensions: ['pdf'],
  tagline: 'Document structure, stream payloads and retained metadata',
  detect: detectPdf,
  parse: parsePdf,
  Lens: PdfLens,
  samples,
};
