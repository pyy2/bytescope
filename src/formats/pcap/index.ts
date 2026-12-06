import type { FormatPlugin } from '../../core/types';
import { PcapLens } from './Lens';
import { detectPcap, parsePcap } from './parser';
import { pcapSamples } from './sample';

export const format: FormatPlugin = {
  id: 'pcap',
  name: 'PCAP Capture',
  extensions: ['pcap'],
  tagline: 'Packet timeline and Ethernet frame dissection',
  detect: detectPcap,
  parse: parsePcap,
  Lens: PcapLens,
  samples: pcapSamples,
};
