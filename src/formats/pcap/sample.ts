import type { SampleFixture } from '../../core/types';

function checksum(bytes: Uint8Array) {
  let sum = 0;
  for (let i = 0; i < bytes.length; i += 2) sum += (bytes[i] << 8) + (bytes[i + 1] ?? 0);
  while (sum > 0xffff) sum = (sum & 0xffff) + (sum >>> 16);
  return ~sum & 0xffff;
}

// A UDP echo request and a TCP SYN, padded to Ethernet's minimum size without FCS.
function frame(tcp: boolean) {
  const bytes = new Uint8Array(60);
  const view = new DataView(bytes.buffer);
  bytes.set([2, 0, 0, 0, 0, 2, 2, 0, 0, 0, 0, 1, 8, 0]);
  const transportSize = tcp ? 20 : 12;
  bytes.set([0x45, 0, 0, 20 + transportSize, 0, tcp ? 2 : 1, 0x40, 0, 64, tcp ? 6 : 17,
    0, 0, 192, 0, 2, 1, 192, 0, 2, 2], 14);
  view.setUint16(24, checksum(bytes.subarray(14, 34)));
  view.setUint16(34, tcp ? 49153 : 49152);
  view.setUint16(36, tcp ? 443 : 7);
  if (tcp) {
    view.setUint32(38, 0x12345678);
    bytes.set([0x50, 0x02, 0xfa, 0xf0], 46);
    const pseudo = new Uint8Array(12 + transportSize);
    pseudo.set(bytes.subarray(26, 34));
    pseudo.set([0, 6, 0, transportSize], 8);
    pseudo.set(bytes.subarray(34, 54), 12);
    view.setUint16(50, checksum(pseudo));
  } else {
    view.setUint16(38, transportSize);
    bytes.set([0x70, 0x69, 0x6e, 0x67], 42);
  }
  return bytes;
}

function buildCapture(little: boolean) {
  const bytes = new Uint8Array(176);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0xa1b2c3d4, little);
  view.setUint16(4, 2, little);
  view.setUint16(6, 4, little);
  view.setUint32(16, 65535, little);
  view.setUint32(20, 1, little);
  for (const [index, pos] of [24, 100].entries()) {
    view.setUint32(pos, 1700000000, little);
    view.setUint32(pos + 4, 125000 + index * 3400, little);
    view.setUint32(pos + 8, 60, little);
    view.setUint32(pos + 12, 60, little);
    bytes.set(frame(index === 1), pos + 16);
  }
  return bytes;
}

export const pcapSamples: SampleFixture[] = [
  {
    id: 'echo-and-syn', name: 'Echo and SYN', fileName: 'echo-and-syn.pcap',
    description: 'A UDP echo request followed 3.4 ms later by a TCP connection attempt.',
    build: () => buildCapture(true),
  },
  {
    id: 'interrupted-write', name: 'Interrupted capture', fileName: 'interrupted.pcap',
    description: 'A big-endian capture ends halfway through the second packet’s IPv4 header.',
    build: () => buildCapture(false).subarray(0, 140),
  },
];
