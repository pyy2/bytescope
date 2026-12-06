import type { ByteRegion, ParsedFile } from '../../core/types';

const THIN = 0xcffaedfe;
const FAT = 0xcafebabe;

function architecture(cpu: number) {
  if (cpu === 0x0100000c) return 'arm64';
  if (cpu === 0x01000007) return 'x86_64';
  return 'CPU 0x' + cpu.toString(16);
}

export function detect(bytes: Uint8Array) {
  if (bytes.length < 4) return false;
  const magic = new DataView(bytes.buffer, bytes.byteOffset, 4).getUint32(0);
  return magic === THIN || magic === FAT;
}

export function parse(bytes: Uint8Array): ParsedFile {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  const result: ParsedFile = {
    formatId: 'macho', formatName: 'Mach-O Binary', summary: 'Mach-O header',
    regions: [], diagnostics: [], bloat: [],
  };
  const word = (offset: number) => view.getUint32(offset, true);
  const big = (offset: number) => view.getUint32(offset);
  const decode = (start: number, end: number) =>
    new TextDecoder().decode(bytes.subarray(start, Math.min(end, start + 1024))).split('\0')[0];
  function error(code: string, message: string, start: number) {
    result.diagnostics.push({ severity: 'error', code, message, start, end: start });
  }
  function region(start: number, limit: number, name: string, summary: string,
    colorIndex: ByteRegion['colorIndex'], category: ByteRegion['category']) {
    const item: ByteRegion = {
      id: 'macho-' + start, start, end: limit - 1, name, summary, category, colorIndex,
    };
    result.regions.push(item);
    return item;
  }
  function thin(base: number, end: number, expectedCpu?: number) {
    if (end - base < 32 || big(base) !== THIN) {
      error('thin-header', 'Missing or unsupported 64-bit Mach-O header', base);
      return;
    }
    const cpu = word(base + 4);
    const count = word(base + 16);
    const limit = base + 32 + word(base + 20);
    region(base, base + 32, architecture(cpu) + ' header', count + ' load commands', 2, 'header');
    if (expectedCpu !== undefined && expectedCpu !== cpu) {
      error('cpu-mismatch', 'Slice CPU differs from architecture table', base + 4);
    }
    if (limit > end) {
      error('command-table', 'Load commands extend beyond this slice', base + 20);
      return;
    }
    let pos = base + 32;
    for (let i = 0; i < count; i++) {
      if (pos + 8 > limit || i >= 8192) {
        error('command-count', 'Command count exceeds available or supported records', base + 16);
        return;
      }
      const cmd = word(pos);
      const size = word(pos + 4);
      if (size < 8 || size % 8 || pos + size > limit) {
        error('command-size', 'Invalid load command size', pos + 4);
        return;
      }
      const segment = cmd === 0x19;
      const dylib = cmd === 0xc;
      const name = segment ? 'LC_SEGMENT_64' : dylib ? 'LC_LOAD_DYLIB' : 'LC 0x' + cmd.toString(16);
      const item = region(pos, pos + size, name, size + ' bytes', segment ? 3 : 5, 'metadata');
      if (segment && size >= 72) {
        item.summary = decode(pos + 8, pos + 24);
        item.fields = ['VM address', 'VM size', 'File offset', 'File size'].map((key, index) => {
          const offset = pos + 24 + index * 8;
          return { key, offset, length: 8, value: '0x' + view.getBigUint64(offset, true).toString(16) };
        });
        if (72 + word(pos + 64) * 80 > size) error('sections', 'Section records exceed command', pos + 64);
      } else if (dylib && size >= 24) {
        const path = word(pos + 8);
        if (path < 24 || path >= size || !bytes.subarray(pos + path, pos + size).includes(0)) {
          error('dylib-path', 'Invalid library path offset or missing terminator', pos + 8);
        } else item.summary = decode(pos + path, pos + size);
      } else if (segment || dylib) error('short-command', 'Command body is incomplete', pos + 4);
      pos += size;
    }
    if (pos !== limit) error('command-span', 'Unused bytes in load command table', pos);
    if (limit < end) region(limit, end, 'Slice data', architecture(cpu), 7, 'payload');
  }
  if (!detect(bytes)) {
    result.diagnostics.push({ severity: 'error', code: 'magic', message: 'Missing Mach-O magic',
      start: bytes.length ? 0 : undefined });
  } else if (big(0) === THIN) {
    thin(0, bytes.length);
  } else if (bytes.length < 8) {
    error('fat-header', 'Incomplete universal header', 0);
  } else {
    const count = big(4);
    result.summary = 'Universal binary · ' + count + ' architectures';
    region(0, 8, 'Universal header', result.summary, 1, 'header');
    const tableEnd = 8 + 20 * count;
    if (tableEnd > bytes.length || count > 256 || count === 0) {
      error('fat-count', 'Invalid or unsupported architecture count', 4);
      return result;
    }
    const spans: { start: number; end: number }[] = [];
    for (let pos = 8; pos < tableEnd; pos += 20) {
      const cpu = big(pos);
      const start = big(pos + 8);
      const size = big(pos + 12);
      const end = start + size;
      region(pos, pos + 20, architecture(cpu) + ' slice', size + ' bytes at 0x' + start.toString(16), 4, 'index');
      if (!size || start < tableEnd || end > bytes.length || spans.some(s => start < s.end && s.start < end)) {
        error('slice-range', 'Slice exceeds file or overlaps another structure', pos + 8);
        continue;
      }
      spans.push({ start, end });
      if (big(pos + 16) > 31 || start % 2 ** big(pos + 16)) error('alignment', 'Misaligned slice', pos + 16);
      thin(start, end, cpu);
    }
  }
  return result;
}
