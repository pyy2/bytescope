import type { BloatSlice, ByteRegion, ColorIndex, FormatDiagnostic, ParsedFile } from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export interface WasmOp {
  mnemonic: string;
  start: number;
  end: number;
}

export interface WasmParsedData {
  ops: WasmOp[];
}

const SECTION_NAMES: Record<number, { name: string; color: ColorIndex; cat: ByteRegion['category'] }> = {
  0: { name: 'Custom Section', color: 6, cat: 'metadata' },
  1: { name: 'Type Section', color: 2, cat: 'metadata' },
  2: { name: 'Import Section', color: 2, cat: 'metadata' },
  3: { name: 'Function Section', color: 3, cat: 'index' },
  4: { name: 'Table Section', color: 3, cat: 'index' },
  5: { name: 'Memory Section', color: 4, cat: 'metadata' },
  6: { name: 'Global Section', color: 4, cat: 'metadata' },
  7: { name: 'Export Section', color: 4, cat: 'index' },
  8: { name: 'Start Section', color: 3, cat: 'index' },
  9: { name: 'Element Section', color: 7, cat: 'payload' },
  10: { name: 'Code Section', color: 5, cat: 'code' },
  11: { name: 'Data Section', color: 8, cat: 'payload' },
};

function readUleb128(bytes: Uint8Array, pos: number): { value: number; next: number } {
  let result = 0;
  let shift = 0;
  let idx = pos;
  while (idx < bytes.length && shift < 35) {
    const b = bytes[idx++];
    result |= (b & 0x7f) << shift;
    if ((b & 0x80) === 0) break;
    shift += 7;
  }
  return { value: result >>> 0, next: idx };
}

function disassembleSimpleBody(bytes: Uint8Array, start: number, end: number): WasmOp[] {
  const ops: WasmOp[] = [];
  let pos = start;
  while (pos <= end) {
    const opStart = pos;
    const opcode = bytes[pos++];
    if (opcode === 0x20 && pos <= end) {
      const arg = readUleb128(bytes, pos);
      pos = arg.next;
      ops.push({ mnemonic: `local.get ${arg.value}`, start: opStart, end: pos - 1 });
    } else if (opcode === 0x41 && pos <= end) {
      const arg = readUleb128(bytes, pos);
      pos = arg.next;
      ops.push({ mnemonic: `i32.const ${arg.value}`, start: opStart, end: pos - 1 });
    } else if (opcode === 0x6a) {
      ops.push({ mnemonic: 'i32.add', start: opStart, end: opStart });
    } else if (opcode === 0x6c) {
      ops.push({ mnemonic: 'i32.mul', start: opStart, end: opStart });
    } else if (opcode === 0x0b) {
      ops.push({ mnemonic: 'end', start: opStart, end: opStart });
    } else {
      ops.push({ mnemonic: `op_${opcode.toString(16).padStart(2, '0')}`, start: opStart, end: opStart });
    }
  }
  return ops;
}

export function detectWasm(bytes: Uint8Array, fileName?: string): boolean {
  if (bytes.length >= 4 && bytes[0] === 0x00 && bytes[1] === 0x61 && bytes[2] === 0x73 && bytes[3] === 0x6d) {
    return true;
  }
  return Boolean(fileName && /\.wasm$/i.test(fileName));
}

export function parseWasm(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  let ops: WasmOp[] = [];

  if (bytes.length < 8) {
    diagnostics.push({
      severity: 'error',
      code: 'TRUNCATED_WASM',
      message: `WASM header requires 8 bytes, found ${bytes.length}.`,
      start: 0,
      end: Math.max(0, bytes.length - 1),
    });
    return {
      formatId: 'wasm',
      formatName: 'WebAssembly Binary',
      summary: 'Truncated WASM module.',
      regions,
      diagnostics,
      bloat,
    };
  }

  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(4, true);

  regions.push({
    id: 'wasm-header',
    name: 'WASM Magic & Version',
    start: 0,
    end: 7,
    colorIndex: 1,
    category: 'header',
    summary: `"\\0asm" magic + binary version ${version}.`,
    fields: [
      { key: 'Magic', value: '00 61 73 6D ("\\0asm")', offset: 0, length: 4 },
      { key: 'Version', value: String(version), offset: 4, length: 4 },
    ],
  });

  let pos = 8;
  let secIndex = 0;
  while (pos < bytes.length) {
    const secStart = pos;
    const secId = bytes[pos++];
    const { value: secLen, next } = readUleb128(bytes, pos);
    pos = next;
    const secEnd = Math.min(bytes.length - 1, pos + secLen - 1);
    const meta = SECTION_NAMES[secId] ?? { name: `Section #${secId}`, color: 7 as ColorIndex, cat: 'payload' as const };

    if (pos + secLen > bytes.length) {
      diagnostics.push({
        severity: 'error',
        code: 'TRUNCATED_SECTION',
        message: `${meta.name} declares ${secLen} bytes but only ${bytes.length - pos} remain.`,
        start: secStart,
        end: bytes.length - 1,
      });
    }

    if (secId === 10 && pos + 3 <= secEnd) {
      // First function body: [funcCount=1, bodySize, localDeclCount=0, ...opcodes]
      const bodyStart = pos + 3;
      ops = disassembleSimpleBody(bytes, bodyStart, secEnd);
    }

    regions.push({
      id: `sec-${secIndex}-${secId}`,
      name: meta.name,
      start: secStart,
      end: secEnd,
      colorIndex: meta.color,
      category: meta.cat,
      summary: `Section id=${secId} (${secLen} B payload) @ ${hexOffset(secStart, 2)}.`,
      fields: [
        { key: 'Section ID', value: `${secId} (${meta.name})`, offset: secStart, length: 1 },
        { key: 'Payload Length', value: `${secLen} bytes`, offset: secStart + 1 },
      ],
    });

    pos = secEnd + 1;
    secIndex++;
  }

  for (const r of regions) {
    bloat.push({ label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id });
  }

  return {
    formatId: 'wasm',
    formatName: 'WebAssembly Binary',
    summary: `WASM v${version} module (${secIndex} sections, ${ops.length} decoded opcodes).`,
    regions,
    diagnostics,
    bloat,
    data: { ops } satisfies WasmParsedData,
  };
}
