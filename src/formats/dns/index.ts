import type { FormatPlugin } from '../../core/types';
import { DnsLens } from './Lens';
import { detectDns, parseDns } from './parser';
import { dnsSamples } from './sample';

export const format: FormatPlugin = {
  id: 'dns',
  name: 'DNS Wire Packet',
  extensions: ['dns'],
  tagline: 'Inspect transaction flags, compressed names, and resource records',
  detect: detectDns,
  parse: parseDns,
  Lens: DnsLens,
  samples: dnsSamples,
};
