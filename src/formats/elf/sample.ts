import type { SampleFixture } from '../../core/types';

function executable() {
  const shoff = 0x150;
  const bytes = new Uint8Array(shoff + 8 * 64);
  const view = new DataView(bytes.buffer);
  const half = (at: number, n: number) => view.setUint16(at, n, true);
  const word = (at: number, n: number) => view.setUint32(at, n, true);
  const wide = (at: number, n: number) => view.setBigUint64(at, BigInt(n), true);
  const putString = (at: number, s: string) => bytes.set(new TextEncoder().encode(s), at);
  const base = 0x400000;
  bytes.set([0x7f, 0x45, 0x4c, 0x46, 2, 1, 1]);
  half(16, 2);
  half(18, 62);
  word(20, 1);
  wide(24, base + 0xb0);
  wide(32, 64);
  wide(40, shoff);
  [64, 56, 2, 64, 8, 7].forEach((n, i) => half(52 + i * 2, n));

  function load(at: number, flags: number, offset: number, address: number, fileSize: number, memorySize: number) {
    word(at, 1);
    word(at + 4, flags);
    wide(at + 8, offset);
    wide(at + 16, address);
    wide(at + 24, address);
    wide(at + 32, fileSize);
    wide(at + 40, memorySize);
    wide(at + 48, 0x1000);
  }
  load(64, 5, 0, base, 0xc6, 0xc6);
  load(120, 6, 0xd0, base + 0x10d0, 8, 72);
  // Linux x86-64 exit(0), a string literal and an initialized data word.
  bytes.set([0x31, 0xff, 0xb8, 60, 0, 0, 0, 0x0f, 0x05], 0xb0);
  putString(0xc0, 'hello\0');
  wide(0xd0, 42);
  const names = '\0.text\0.rodata\0.data\0.bss\0.symtab\0.strtab\0.shstrtab\0';
  putString(0x108, '\0_start\0');
  putString(0x110, names);
  function section(i: number, name: string, type: number, flags: number, address: number,
    offset: number, size: number, align: number) {
    const at = shoff + i * 64;
    word(at, names.indexOf(name));
    word(at + 4, type);
    wide(at + 8, flags);
    wide(at + 16, address);
    wide(at + 24, offset);
    wide(at + 32, size);
    wide(at + 48, align);
  }
  section(1, '.text', 1, 6, base + 0xb0, 0xb0, 9, 1);
  section(2, '.rodata', 1, 2, base + 0xc0, 0xc0, 6, 1);
  section(3, '.data', 1, 3, base + 0x10d0, 0xd0, 8, 8);
  section(4, '.bss', 8, 3, base + 0x10d8, 0xd8, 64, 8);
  section(5, '.symtab', 2, 0, 0, 0xd8, 48, 8);
  section(6, '.strtab', 3, 0, 0, 0x108, 8, 1);
  section(7, '.shstrtab', 3, 0, 0, 0x110, names.length, 1);
  const symtab = shoff + 5 * 64;
  word(symtab + 40, 6);
  word(symtab + 44, 1);
  wide(symtab + 56, 24);
  word(0xf0, 1); // Elf64_Sym[1], GLOBAL FUNC _start in .text
  bytes[0xf4] = 0x12;
  half(0xf6, 1);
  wide(0xf8, base + 0xb0);
  wide(0x100, 9);
  return bytes;
}

export const samples: SampleFixture[] = [
  {
    id: 'elf-exit', name: 'Minimal Linux executable', fileName: 'exit.elf',
    description: 'An x86-64 entry symbol, two load segments and a zero-filled .bss.',
    build: executable,
  },
  {
    id: 'elf-damaged', name: 'Damaged load segment', fileName: 'damaged.elf',
    description: 'A writable executable segment overclaims its file extent and the entry point is unmapped.',
    build() {
      const bytes = executable();
      const view = new DataView(bytes.buffer);
      view.setUint32(68, 7, true);
      view.setBigUint64(96, 4096n, true);
      view.setBigUint64(24, 0x410000n, true);
      return bytes;
    },
  },
];
