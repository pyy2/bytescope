import type { SampleFixture } from '../../core/types';

const utf8 = (value: string) => new TextEncoder().encode(value);
const word = (n: number) => [n & 255, (n >>> 8) & 255];
const dword = (n: number) => [...word(n), ...word(n >>> 16)];

function buildArchive() {
  const files = [
    {
      name: 'note.txt', method: 0, crc: 0xe3ca6a9c, size: 11,
      payload: utf8('Hello ZIP!\n'), comment: '', flags: 0,
    },
    {
      name: 'café.log', method: 8, crc: 0x64e94697, size: 132,
      // Raw DEFLATE stream for six lines of "ByteScope archive log\n".
      payload: [115, 170, 44, 73, 13, 78, 206, 47, 72, 85, 72, 44, 74,
        206, 200, 44, 75, 85, 200, 201, 79, 231, 114, 162, 171, 40, 0],
      comment: 'session log', flags: 0x0808,
    },
  ];
  const records: number[] = [];
  const directory: number[] = [];
  for (const file of files) {
    const name = utf8(file.name);
    const comment = utf8(file.comment);
    const localOffset = records.length;
    const attributes = [...word(20), ...word(file.flags), ...word(file.method),
      ...word(0x645c), ...word(0x5a83)]; // 2025-04-03 12:34:56, DOS local time
    const sizes = [...dword(file.crc), ...dword(file.payload.length), ...dword(file.size)];
    const streamed = Boolean(file.flags & 8);
    records.push(...dword(0x04034b50), ...attributes, ...(streamed ? Array(12).fill(0) : sizes),
      ...word(name.length), ...word(0), ...name, ...file.payload);
    if (streamed) records.push(...dword(0x08074b50), ...sizes);
    directory.push(...dword(0x02014b50), ...word(0x0314), ...attributes, ...sizes,
      ...word(name.length), ...word(0), ...word(comment.length), ...word(0), ...word(1),
      ...dword(0x81a40000), ...dword(localOffset), ...name, ...comment);
  }
  const comment = utf8('Field notes');
  return Uint8Array.from([...records, ...directory, ...dword(0x06054b50), ...dword(0),
    ...word(files.length), ...word(files.length), ...dword(directory.length),
    ...dword(records.length), ...word(comment.length), ...comment]);
}

function buildWrappedArchive() {
  const archive = buildArchive();
  const prefix = utf8('%PDF-1.4\n');
  const bytes = Uint8Array.from([...prefix, ...archive, ...utf8('%%EOF\n')]);
  const view = new DataView(bytes.buffer);
  const footer = prefix.length + archive.length - 22 - 'Field notes'.length;
  const directory = prefix.length + view.getUint32(footer + 16, true);
  // Inflate only the size declaration in the second index record.
  view.setUint32(directory + 46 + 'note.txt'.length + 24, 32 * 1024 * 1024, true);
  return bytes;
}

export const samples: SampleFixture[] = [
  {
    id: 'note', name: 'Field notes', fileName: 'notes.zip', build: buildArchive,
    description: 'A stored note and a streamed DEFLATE log with a UTF-8 filename and data descriptor.',
  },
  {
    id: 'wrapped', name: 'Wrapped field notes', fileName: 'wrapped.zip', build: buildWrappedArchive,
    description: 'PDF markers surround a ZIP whose directory exaggerates the expanded log size.',
  },
];
