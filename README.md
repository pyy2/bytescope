# ByteScope

Zero-backend, local-first visual binary X-ray workbench. Drop any binary file into the browser to inspect its real internal machinery synced byte-for-byte with a virtualized hex + ASCII map, byte budget breakdown, and forensics diagnostics.

## Quickstart

```bash
npm install
npm run dev
npm test
npm run build
```

## Parallel Codex Swarm (Zero Merge Conflicts)

Every format plugin lives in its own isolated directory (`src/formats/<slug>/`) and is auto-discovered at build time via `import.meta.glob`.

```bash
# View built formats + 32 queued formats across Waves 1-4
npm run swarm:list

# Run Wave 1 (8 media/image dissectors in parallel git worktrees)
npm run swarm:run -- --wave 1 --concurrency 8

# Or run specific formats
npm run swarm:run -- --formats png,mp4,zip,pdf --concurrency 4
```

See [AGENTS.md](./AGENTS.md) for the format plugin contract and [docs/prototype/bytescope_demo.html](./docs/prototype/bytescope_demo.html) for the original standalone interactive prototype.
