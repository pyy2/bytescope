import type { SampleFixture } from '../../core/types';

const encoder = new TextEncoder();
const ascii = (text: string) => encoder.encode(text);
const u16 = (n: number) => [n & 255, (n >>> 8) & 255];
const u32 = (n: number) => [...u16(n), ...u16(n >>> 16)];
const u64 = (n: number) => [...u32(n), 0, 0, 0, 0];

function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function tensorPickle() {
  const unicode = (s: string) => [0x58, ...u32(s.length), ...ascii(s)];
  return Uint8Array.from([
    0x80, 2, 0x7d, ...unicode('weight'),
    ...ascii('ctorch._utils\n_rebuild_tensor_v2\n'), 0x28,
    // Persistent storage ID: ('storage', FloatStorage, '0', 'cpu', 4)
    0x28, ...unicode('storage'), ...ascii('ctorch\nFloatStorage\n'),
    ...unicode('0'), ...unicode('cpu'), 0x4b, 4, 0x74, 0x51,
    0x4b, 0,                     // storage offset
    0x4b, 2, 0x4b, 2, 0x86,     // shape (2, 2)
    0x4b, 2, 0x4b, 1, 0x86,     // stride (2, 1)
    0x89, ...ascii('ccollections\nOrderedDict\n)R'),
    0x74, 0x52, 0x73, 0x2e,     // rebuild tensor, store weight, STOP
  ]);
}

function buildCheckpoint(forensic: boolean) {
  const storage = new Uint8Array(16);
  const view = new DataView(storage.buffer);
  [1, 0, 0, 1].forEach((value, i) => view.setFloat32(i * 4, value, true));

  // The forensic stream has an invalid, empty argument tuple; no executable expression.
  const pickle = forensic
    ? Uint8Array.from([0x80, 4, 0x8c, 8, ...ascii('builtins'), 0x8c, 4, ...ascii('eval'), 0x93, 0x29, 0x52, 0x2e])
    : tensorPickle();
  const members = [
    { name: 'archive/data.pkl', bytes: pickle },
    { name: 'archive/byteorder', bytes: ascii('little') },
    { name: 'archive/data/0', bytes: storage },
    { name: 'archive/version', bytes: ascii('3\n') },
  ];
  if (forensic) members.push({ name: 'archive/../notes.txt', bytes: ascii('training notes\n') });

  const locals: number[] = [];
  const directory: number[] = [];
  for (const member of members) {
    const offset = locals.length;
    const name = ascii(member.name);
    const size = member.bytes.length;
    // PyTorch pads the local extra field so the first payload byte is 64-byte aligned.
    const pad = (64 - ((offset + 30 + name.length + 4) % 64)) % 64;
    const extra = [...u16(0x4246), ...u16(pad), ...Array(pad).fill(0x5a)];
    const common = [...u16(20), ...u16(0x0808), ...u16(0), ...u16(0), ...u16(0x5821)];
    const sizes = [...u32(crc32(member.bytes)), ...u32(size), ...u32(size)];
    locals.push(...u32(0x04034b50), ...common, ...Array(12).fill(0), ...u16(name.length),
      ...u16(extra.length), ...name, ...extra, ...member.bytes, ...u32(0x08074b50), ...sizes);
    directory.push(...u32(0x02014b50), ...u16(45), ...common, ...sizes, ...u16(name.length),
      ...u16(0), ...u16(0), ...u16(0), ...u16(0), ...u32(0), ...u32(offset), ...name);
  }
  const count = members.length;
  const zip64At = locals.length + directory.length;
  return Uint8Array.from([
    ...locals, ...directory,
    ...u32(0x06064b50), ...u64(44), ...u16(45), ...u16(45), ...u32(0), ...u32(0),
    ...u64(count), ...u64(count), ...u64(directory.length), ...u64(locals.length),
    ...u32(0x07064b50), ...u32(0), ...u64(zip64At), ...u32(1),
    ...u32(0x06054b50), ...u32(0), ...u16(count), ...u16(count),
    ...u32(directory.length), ...u32(locals.length), ...u16(0),
  ]);
}

export const pytorchSamples: SampleFixture[] = [
  {
    id: 'identity', name: 'Identity weights', fileName: 'identity.pth',
    description: 'A protocol 2 state dictionary with a 2 × 2 float32 identity matrix in CPU storage.',
    build: () => buildCheckpoint(false),
  },
  {
    id: 'tampered', name: 'Tampered checkpoint', fileName: 'tampered.ckpt',
    description: 'A protocol 4 pickle references a risky callable. A stray notes file has a traversal path.',
    build: () => buildCheckpoint(true),
  },
];
