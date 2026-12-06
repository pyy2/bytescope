import type { SampleFixture } from '../../core/types';

function buildImage(wide = false) {
  const bytes = new Uint8Array(2048);
  const view = new DataView(bytes.buffer);
  const word = (at: number, value: number) => view.setUint16(at, value, true);
  const dword = (at: number, value: number) => view.setUint32(at, value, true);
  const encoder = new TextEncoder();
  word(0, 0x5a4d);
  word(2, 128);
  word(4, 1);
  word(8, 4);
  word(12, 0xffff);
  word(16, 0x100);
  word(24, 64);
  dword(60, 128);
  // DOS stub prints the $-terminated message, then exits.
  bytes.set([0x0e, 0x1f, 0xba, 16, 0, 0xb4, 9, 0xcd, 0x21, 0xb8, 1, 0x4c, 0xcd, 0x21], 64);
  bytes.set(encoder.encode('This program requires Windows.\r\n$'), 80);

  dword(128, 0x4550);
  word(132, wide ? 0x8664 : 0x14c);
  word(134, 3);
  dword(136, 0x60000000);
  word(148, wide ? 240 : 224);
  word(150, wide ? 0x2023 : 0x103);
  const opt = 152;
  word(opt, wide ? 0x20b : 0x10b);
  dword(opt + 4, 512);
  dword(opt + 8, 1024);
  dword(opt + 16, 4096);
  dword(opt + 20, 4096);
  if (wide) view.setBigUint64(opt + 24, 0x180000000n, true);
  else {
    dword(opt + 24, 8192);
    dword(opt + 28, 0x400000);
  }
  dword(opt + 32, 4096);
  dword(opt + 36, 512);
  word(opt + 40, 6);
  word(opt + 48, 6);
  dword(opt + 56, 16384);
  dword(opt + 60, 512);
  word(opt + 68, 3);
  word(opt + 70, 0x100);
  const stride = wide ? 8 : 4;
  [0x100000, 4096, 0x100000, 4096].forEach((value, i) => dword(opt + 72 + i * stride, value));
  const dir = opt + (wide ? 112 : 96);
  dword(dir - 4, 16);
  dword(dir + 16, 12288);
  dword(dir + 20, 96);
  ['.text', '.rdata', '.rsrc'].forEach((name, i) => {
    const record = dir + 128 + 40 * i;
    bytes.set(encoder.encode(name), record);
    dword(record + 8, [3, 10, 96][i]);
    dword(record + 12, 4096 * (i + 1));
    dword(record + 16, 512);
    dword(record + 20, 512 * (i + 1));
    dword(record + 36, i ? 0x40000040 : 0x60000020);
  });
  bytes.set([0x31, 0xc0, 0xc3], 512);
  bytes.set(encoder.encode('ByteScope'), 1024);
  // RT_RCDATA → resource 101 → en-US → eight bytes of data.
  const root = 1536;
  [10, 101, 0x409].forEach((id, level) => {
    const at = root + level * 24;
    word(at + 14, 1);
    dword(at + 16, id);
    dword(at + 20, level === 2 ? 72 : 0x80000000 + (level + 1) * 24);
  });
  dword(root + 72, 0x3058);
  dword(root + 76, 8);
  bytes.set(encoder.encode('PE DEMO\n'), root + 88);
  return bytes;
}

function buildInterruptedDLL() {
  const bytes = buildImage(true);
  // A damaged section record grants write access to code. The copy also ends mid-resource.
  new DataView(bytes.buffer).setUint32(392 + 36, 0xe0000020, true);
  return bytes.subarray(0, 1600);
}

export const samples: SampleFixture[] = [
  {
    id: 'minimal', name: 'Console image', fileName: 'console.exe',
    description: 'PE32 console executable with a DOS message, read-only data and an RCDATA resource.',
    build: () => buildImage(),
  },
  {
    id: 'partial', name: 'Interrupted DLL', fileName: 'partial.dll',
    description: 'PE32+ DLL with writable code and a resource section cut short during copying.',
    build: buildInterruptedDLL,
  },
];
