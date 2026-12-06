import type { SampleFixture } from '../../core/types';

function buildImage() {
  const bytes = new Uint8Array(2048);
  const view = new DataView(bytes.buffer);
  const word = (at: number, value: number) => view.setUint16(at, value, true);
  const dword = (at: number, value: number) => view.setUint32(at, value, true);
  word(0, 0x5a4d);
  word(2, 128);
  word(4, 1);
  word(8, 4);
  word(12, 0xffff);
  word(16, 0x100);
  word(24, 64);
  dword(60, 128);
  bytes.set([0xb8, 0, 0x4c, 0xcd, 0x21], 64);
  dword(128, 0x4550);
  word(132, 0x14c);
  word(134, 3);
  word(148, 224);
  word(150, 0x103);
  const opt = 152;
  word(opt, 0x10b);
  dword(opt + 4, 512);
  dword(opt + 8, 1024);
  dword(opt + 16, 4096);
  dword(opt + 20, 4096);
  dword(opt + 24, 8192);
  dword(opt + 28, 0x400000);
  dword(opt + 32, 4096);
  dword(opt + 36, 512);
  word(opt + 40, 4);
  word(opt + 48, 4);
  dword(opt + 56, 16384);
  dword(opt + 60, 512);
  word(opt + 68, 3);
  for (const offset of [72, 80]) {
    dword(opt + offset, 0x100000);
    dword(opt + offset + 4, 4096);
  }
  dword(opt + 92, 16);
  dword(opt + 112, 12288);
  dword(opt + 116, 16);
  const encoder = new TextEncoder();
  ['.text', '.rdata', '.rsrc'].forEach((name, i) => {
    const record = 376 + 40 * i;
    bytes.set(encoder.encode(name), record);
    dword(record + 8, [3, 10, 16][i]);
    dword(record + 12, 4096 * (i + 1));
    dword(record + 16, 512);
    dword(record + 20, 512 * (i + 1));
    dword(record + 36, i ? 0x40000040 : 0x60000020);
  });
  bytes.set([0x31, 0xc0, 0xc3], 512);
  bytes.set(encoder.encode('ByteScope'), 1024);
  return bytes;
}

export const samples: SampleFixture[] = [
  {
    id: 'minimal', name: 'Console image', fileName: 'console.exe',
    description: 'PE32 console executable with three mapped sections.',
    build: buildImage,
  },
  {
    id: 'partial', name: 'Interrupted copy', fileName: 'partial.exe',
    description: 'A partial resource section exposes a cut-off file transfer.',
    build: () => buildImage().subarray(0, 1600),
  },
];
