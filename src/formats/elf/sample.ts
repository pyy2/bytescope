import type { SampleFixture } from '../../core/types';

function executable() {
  const bytes = new Uint8Array(256 + 6 * 64);
  const view = new DataView(bytes.buffer);
  const half = (at: number, n: number) => view.setUint16(at, n, true);
  const word = (at: number, n: number) => view.setUint32(at, n, true);
  const wide = (at: number, n: number) => view.setBigUint64(at, BigInt(n), true);
  const base = 0x400000;
  bytes.set([127, 69, 76, 70, 2, 1, 1]);
  half(16, 2);
  half(18, 62);
  word(20, 1);
  wide(24, base + 120);
  wide(32, 64);
  wide(40, 256);
  [64, 56, 1, 64, 6, 5].forEach((n, i) => half(52 + i * 2, n));
  word(64, 1);
  word(68, 5);
  wide(80, base);
  wide(88, base);
  wide(96, 140);
  wide(104, 140);
  wide(112, 4096);
  // Linux x86-64 exit(0), followed by a read-only string.
  bytes.set([0x31, 0xff, 0xb8, 60, 0, 0, 0, 0x0f, 0x05], 120);
  const encode = (s: string) => new TextEncoder().encode(s);
  bytes.set(encode('hello\0'), 134);
  const names = '\0.text\0.rodata\0.symtab\0.strtab\0.shstrtab\0';
  bytes.set(encode(names), 200);
  function section(i: number, name: string, type: number, flags: number, offset: number, size: number, align: number) {
    const at = 256 + i * 64;
    word(at, names.indexOf(name));
    word(at + 4, type);
    wide(at + 8, flags);
    wide(at + 16, flags ? base + offset : 0);
    wide(at + 24, offset);
    wide(at + 32, size);
    wide(at + 48, align);
  }
  section(1, '.text', 1, 6, 120, 9, 1);
  section(2, '.rodata', 1, 2, 134, 6, 1);
  section(3, '.symtab', 2, 0, 144, 48, 8);
  section(4, '.strtab', 3, 0, 192, 8, 1);
  section(5, '.shstrtab', 3, 0, 200, names.length, 1);
  word(488, 4);
  word(492, 1);
  wide(504, 24);
  bytes.set(encode('\0_start\0'), 192);
  word(168, 1);
  bytes[172] = 0x12;
  half(174, 1);
  wide(176, base + 120);
  wide(184, 9);
  return bytes;
}

export const samples: SampleFixture[] = [
  {
    id: 'elf-exit', name: 'Minimal Linux executable', fileName: 'exit.elf',
    description: 'A single load segment with code, read-only data and a named entry symbol.',
    build: executable,
  },
  {
    id: 'elf-damaged', name: 'Damaged load segment', fileName: 'damaged.elf',
    description: 'A program header claims more file bytes than the specimen contains.',
    build() {
      const bytes = executable();
      new DataView(bytes.buffer).setBigUint64(96, 4096n, true);
      return bytes;
    },
  },
];
