import type { FormatPlugin } from '../../core/types';
import { ZipLens } from './Lens';
import { detectZip, parseZip } from './parser';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'zip',
  name: 'ZIP Archive',
  extensions: ['zip', 'jar', 'docx'],
  tagline: 'Follow directory pointers, compare member sizes, and locate bytes outside the archive',
  detect: detectZip,
  parse: parseZip,
  Lens: ZipLens,
  samples,
};
