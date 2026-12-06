import type { FormatPlugin } from '../../core/types';
import { detectElf, parseElf } from './parser';
import { ElfLens } from './Lens';
import { samples } from './sample';

export const format: FormatPlugin = {
  id: 'elf',
  name: 'ELF Executable',
  extensions: ['elf', 'so', 'o'],
  tagline: 'Trace ELF64 segments and sections from disk to virtual memory',
  detect: detectElf,
  parse: parseElf,
  Lens: ElfLens,
  samples,
};
