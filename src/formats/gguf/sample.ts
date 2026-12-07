import type { SampleFixture } from '../../core/types';

class FixtureWriter {
  readonly bytes: number[] = [];
  readonly encoder = new TextEncoder();

  uint(value: number | bigint, width: number) {
    let remaining = BigInt(value);
    for (let i = 0; i < width; i++) {
      this.bytes.push(Number(remaining & 255n));
      remaining >>= 8n;
    }
  }

  string(value: string) {
    const encoded = this.encoder.encode(value);
    this.uint(encoded.length, 8);
    this.bytes.push(...encoded);
  }

  key(name: string, type: number) {
    this.string(name);
    this.uint(type, 4);
  }

  tensor(name: string, dimensions: (number | bigint)[], type: number, offset: number) {
    this.string(name);
    this.uint(dimensions.length, 4);
    for (const size of dimensions) this.uint(size, 8);
    this.uint(type, 4);
    this.uint(offset, 8);
  }
}

function buildShard(forensic: boolean): Uint8Array {
  const writer = new FixtureWriter();
  writer.bytes.push(0x47, 0x47, 0x55, 0x46);
  writer.uint(forensic ? 2 : 3, 4);
  writer.uint(forensic ? 4 : 3, 8);
  writer.uint(forensic ? 7 : 6, 8);
  writer.key('general.architecture', 8);
  writer.string('llama');
  writer.key('llama.context_length', 4);
  writer.uint(2048, 4);
  writer.key('general.quantization_version', 4);
  writer.uint(2, 4);
  writer.key('general.alignment', 4);
  writer.uint(32, 4);
  writer.key('tokenizer.ggml.model', 8);
  writer.string('llama');
  writer.key('tokenizer.ggml.tokens', 9);
  writer.uint(8, 4);
  writer.uint(4, 8);
  for (const token of ['<unk>', '<s>', '</s>', '▁byte']) writer.string(token);
  if (forensic) {
    writer.key('tokenizer.chat_template', 8);
    // Literal audit markers in a Jinja comment exercise the static scanner.
    writer.string('{{ bos_token }}\n{# ' + '模型 '.repeat(24) + '__subclasses__ __globals__ __builtins__ popen os.system #}');
  }

  const q8Offset = forensic ? 544 : 288;
  const f16Offset = q8Offset + 64;
  writer.tensor('blk.0.attn_q.weight', [256, 2], 12, 0);
  writer.tensor('blk.0.attn_k.weight', [32, 1], 8, q8Offset);
  writer.tensor('output_norm.weight', [32], 1, f16Offset);
  if (forensic) writer.tensor('blk.0.ffn_gate.weight', [1n << 63n, 2], 1, 4096);

  const base = Math.ceil(writer.bytes.length / 32) * 32;
  const result = new Uint8Array(base + f16Offset + 64 + (forensic ? 96 : 0));
  result.set(writer.bytes);
  const view = new DataView(result.buffer);
  for (let block = 0; block < 2; block++) {
    const start = base + block * 144;
    view.setUint16(start, 0x2400, true);
    view.setUint16(start + 2, 0x2000, true);
    result.fill(0x41, start + 4, start + 16);
    for (let i = 0; i < 128; i++) result[start + 16 + i] = (i + block) & 255;
  }
  view.setUint16(base + q8Offset, 0x2800, true);
  for (let i = 0; i < 32; i++) {
    view.setInt8(base + q8Offset + 2 + i, i - 16);
    view.setUint16(base + f16Offset + 2 * i, 0x3c00, true);
  }
  if (forensic) {
    result[base + q8Offset + 34] = 0xbd;
    result.set(writer.encoder.encode('stale export footer'), base + f16Offset + 64);
  }
  return result;
}

export const ggufSamples: SampleFixture[] = [
  {
    id: 'mixed-weights', name: 'Mixed-precision Llama weights', fileName: 'llama-weights.gguf',
    description: 'A compact v3 weight specimen with two Q4_K blocks, one Q8_0 block, F16 norms, and a four-token vocabulary.',
    build: () => buildShard(false),
  },
  {
    id: 'gapped-export', name: 'Chat template and tensor overflow', fileName: 'gapped-export.gguf',
    description: 'A v2 forensic shard with literal Jinja indicators, a 64-bit shape overflow, an out-of-file tensor, and stale weight data.',
    build: () => buildShard(true),
  },
];
