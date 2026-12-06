import type { SampleFixture } from '../../core/types';

function bundle() {
  const bytes = new Uint8Array(144);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, value: number) => view.setUint32(offset, value, true);
  write(0, 0xfeedfacf);
  write(4, 0x0100000c);
  write(12, 8); // MH_BUNDLE
  write(16, 2);
  write(20, 112);
  write(32, 0x19);
  write(36, 72);
  bytes.set(new TextEncoder().encode('__TEXT'), 40);
  write(64, 0x4000);
  write(80, bytes.length);
  write(88, 5);
  write(92, 5);
  write(104, 12);
  write(108, 40);
  write(112, 24);
  bytes.set(new TextEncoder().encode('/usr/lib/a'), 128);
  return bytes;
}

function damagedUniversal() {
  const bytes = new Uint8Array(560);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0xcafebabe);
  view.setUint32(4, 2);
  for (const [entry, cpu, start] of [[8, 0x0100000c, 256], [28, 0x01000007, 512]]) {
    view.setUint32(entry, cpu);
    view.setUint32(entry + 8, start);
    view.setUint32(entry + 12, 144);
    view.setUint32(entry + 16, 8);
  }
  bytes.set(bundle(), 256);
  bytes.set(bundle().subarray(0, 48), 512);
  view.setUint32(516, 0x01000007, true);
  return bytes;
}

export const samples: SampleFixture[] = [
  { id: 'arm-bundle', name: 'ARM64 bundle', fileName: 'bundle.macho',
    description: 'Minimal bundle with a text mapping and a library dependency.', build: bundle },
  { id: 'cut-universal', name: 'Truncated universal bundle', fileName: 'partial.macho',
    description: 'An intact ARM64 slice precedes a clipped Intel slice.', build: damagedUniversal },
];
