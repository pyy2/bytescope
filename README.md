# ByteScope

**Zero-backend, 100% client-side visual binary X-ray and AI model exploit scanner across 57 binary file formats.**

Drop any file into your browser to inspect its internal machinery synced byte-for-byte with a virtualized 60fps Hex & ASCII map, Shannon entropy minimap, byte budget breakdown, and security/forensics diagnostics. **Files never leave your machine and zero model code is ever executed.**

---

## Key Features

- **57 Bespoke Visual Lenses ↔ Virtualized Hex & ASCII Map:** Every format ships with a custom interactive SVG/visual lens synced bi-directionally with an `O(log N)` interval-indexed Hex & ASCII viewport. Click any structure, atom, tensor, B-tree cell, glyph contour, or VM opcode to jump straight to its exact raw bytes—and vice versa.
- **Hugging Face & AI Model Supply-Chain Exploit Scanner (`AI / HF Models` filter):** Static, zero-execution security auditing across 8 ML model formats:
  - **Python Pickle VM (`.pkl`, `.pickle`, `.joblib`):** Protocol 0–5 stack-machine disassembler + critical RCE detector (`GLOBAL` / `STACK_GLOBAL` + `REDUCE` targeting `os`/`posix.system`, `subprocess`, `builtins.eval`/`exec`, `importlib`, `socket`, `pip`).
  - **PyTorch Checkpoints (`.pt`, `.pth`, `.ckpt`):** Unwraps outer ZIP containers, flags Zip-Slip (`../`) traversal, and disassembles embedded `data.pkl` opcodes mapped to their exact outer-file byte offsets.
  - **GGUF LLM Weights (`.gguf`):** Inspects v2/v3 metadata, `Q4_K`/`Q8_0`/`F16` tensor blocks, CVE-2024-34359 Jinja2 `tokenizer.chat_template` SSTI gadgets, and `uint64` dimension/allocation overflows.
  - **SafeTensors (`.safetensors`):** Audits `shape × dtype` overflows, out-of-bounds/overlapping `data_offsets`, unmapped-hole polyglot smuggling, oversized header DoS, and `__metadata__` `auto_map` hooks.
  - **ONNX (`.onnx`):** Protobuf `ModelProto`/`GraphProto` DAG visualizer + `external_data` path-traversal CVE scanner (CVE-2022-25882 / CVE-2024-27318).
  - **Keras v3 (`.keras`):** Unwraps `config.json` layer graphs and flags `Lambda` layer Python bytecode RCE & custom object hooks.
  - **TensorFlow Lite (`.tflite`):** `TFL3` FlatBuffers vtable/buffer OOB & `CUSTOM`/`FLEX` operator scanner.
  - **NumPy (`.npy`):** Flags `allow_pickle=True` object-dtype (`|O`) arrays carrying embedded Pickle RCE payloads.
- **Live Binary Hex Surgery & Round-Trip Export:** Double-click any byte (or use the inline `Patch` control) to edit bytes in-place (`00`–`FF`), watch visual lenses, CRCs, and forensic diagnostics react live, diff/reset modified bytes, and download the patched binary.
- **Entropy & Region Minimap + Byte Budget:** 64-slice Shannon entropy profile (`0–8 bits/B`) and proportional storage breakdown to spot compressed/encrypted blocks, padding bloat, and trailing polyglots at a glance.

---

## Supported Formats (57)

| Category | Count | Formats |
| :--- | :---: | :--- |
| **AI / ML Models & Weights** | 8 | `gguf`, `safetensors`, `pytorch` (`.pt`/`.pth`/`.ckpt`), `pickle` (`.pkl`/`.joblib`), `onnx`, `keras`, `tflite`, `npy` |
| **Images, 3D & Documents** | 11 | `png`, `jpeg`, `webp`, `avif` (`.avif`/`.heic`), `gif`, `psd`, `tiff`, `bmp`, `ico`, `glb` (glTF 2.0), `pdf` |
| **Audio, Video & Fonts** | 8 | `mp4` (`.mp4`/`.mov`/`.m4a`), `mp3`, `flac`, `ogg`, `wav`, `midi`, `ttf` (`.ttf`/`.otf`), `woff2` |
| **Archives & Compression** | 6 | `zip` (`.zip`/`.jar`/`.docx`), `sevenz` (`.7z`), `gzip`, `tar`, `zstd`, `lz4` |
| **Executables, Bytecode & Certs** | 8 | `wasm`, `elf`, `macho`, `pe` (`.exe`/`.dll`), `dex`, `class` (JVM), `pyc` (Python), `der` (ASN.1 / X.509) |
| **Databases, Data & Network** | 10 | `sqlite`, `sqlitewal`, `parquet`, `arrow`, `pcap`, `dns`, `bson`, `msgpack`, `cbor`, `protobuf` |
| **Science, Bio, Medical & Git** | 6 | `pdb` (Protein 3D C-alpha), `fits` (NASA FITS), `hdf5`, `dicom`, `gitpack`, `gitindex` |

---

## Quickstart

```bash
npm install
npm run dev      # Local dev server at http://127.0.0.1:5173/
npm test         # Runs all 57 Vitest suites (755 tests, incl. Lens mount + truncation fuzzing)
npm run build    # Strict tsc --noEmit + code-split Vite production build
```

---

## Architecture & Zero-Conflict Plugin SDK

Every format dissector is completely self-contained in `src/formats/<slug>/` (`index.ts`, `parser.ts`, `Lens.tsx`, `sample.ts`, `__tests__/parser.test.ts`) and auto-discovered at build time via `import.meta.glob('../formats/*/index.ts')` in `src/core/registry.ts`—zero central registry edits required.

### Parallel Worktree Swarm Runner

```bash
# List all built formats and backlog waves
npm run swarm:list

# Run a wave or specific formats in parallel isolated git worktrees
npm run swarm:run -- --wave 7 --concurrency 8 --effort xhigh
```

See [AGENTS.md](./AGENTS.md) for the format plugin contract, [docs/STATE_MACHINES.md](./docs/STATE_MACHINES.md) for the formal state-machine & invariant specification, and [docs/prototype/bytescope_demo.html](./docs/prototype/bytescope_demo.html) for the original standalone interactive prototype.

---

## License

Licensed under the [Apache License, Version 2.0](./LICENSE).
