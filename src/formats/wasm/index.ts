import type { FormatPlugin } from '../../core/types';
import { detectWasm, parseWasm } from './parser';
import { WasmLens } from './Lens';
import { wasmSamples } from './sample';

export const format: FormatPlugin = {
  id: 'wasm',
  name: 'WebAssembly',
  extensions: ['wasm'],
  tagline: 'LEB128 section pipeline & opcode disassembly X-ray',
  detect: detectWasm,
  parse: parseWasm,
  Lens: WasmLens,
  samples: wasmSamples,
};
