import type { SampleFixture } from '../../core/types';

const arm = 0x0100000c;
const intel = 0x01000007;

function bundle(cpu = arm) {
  const bytes = new Uint8Array(256);
  const view = new DataView(bytes.buffer);
  const word = (offset: number, value: number) => view.setUint32(offset, value, true);
  const wide = (offset: number, value: bigint) => view.setBigUint64(offset, value, true);
  const name = (offset: number, value: string) => bytes.set(new TextEncoder().encode(value), offset);
  const vm = 0x100000000n;
  word(0, 0xfeedfacf);
  word(4, cpu);
  word(8, cpu === intel ? 3 : 0);
  word(12, 8); // MH_BUNDLE
  word(16, 2);
  word(20, 208);
  word(24, 0x85); // MH_NOUNDEFS | MH_DYLDLINK | MH_TWOLEVEL

  word(32, 0x19);
  word(36, 152);
  name(40, '__TEXT');
  wide(56, vm);
  wide(64, cpu === arm ? 0x4000n : 0x1000n);
  wide(80, BigInt(bytes.length));
  word(88, 5);
  word(92, 5);
  word(96, 1);
  name(104, '__text');
  name(120, '__TEXT');
  wide(136, vm + 240n);
  wide(144, cpu === arm ? 8n : 3n);
  word(152, 240);
  word(156, 2);
  word(168, 0x80000400); // Pure and some instructions

  word(184, 12);
  word(188, 56);
  word(192, 24);
  word(200, 0x05490100);
  word(204, 0x00010000);
  name(208, '/usr/lib/libSystem.B.dylib');
  // Return zero in the appropriate calling convention.
  bytes.set(cpu === arm ? [0, 0, 0x80, 0x52, 0xc0, 3, 0x5f, 0xd6] : [0x31, 0xc0, 0xc3], 240);
  return bytes;
}

function universal(clipped: boolean) {
  const bytes = new Uint8Array(clipped ? 560 : 768);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0xcafebabe);
  view.setUint32(4, 2);
  for (const [entry, cpu, start] of [[8, arm, 256], [28, intel, 512]]) {
    view.setUint32(entry, cpu);
    view.setUint32(entry + 4, cpu === intel ? 3 : 0);
    view.setUint32(entry + 8, start);
    view.setUint32(entry + 12, 256);
    view.setUint32(entry + 16, 8);
    bytes.set(bundle(cpu).subarray(0, bytes.length - start), start);
  }
  return bytes;
}

export const samples: SampleFixture[] = [
  { id: 'arm-bundle', name: 'ARM64 bundle', fileName: 'bundle.macho', build: bundle,
    description: 'A two-instruction __text section and a versioned dependency on libSystem.' },
  { id: 'cut-universal', name: 'Truncated universal bundle', fileName: 'partial.macho', build: () => universal(true),
    description: 'The Intel descriptor claims 256 bytes, but only 48 survive after the intact ARM64 slice.' },
  { id: 'universal', name: 'Universal bundle', fileName: 'universal.macho', build: () => universal(false),
    description: 'ARM64 and x86_64 builds of the same bundle, each with its own section and command table.' },
];
