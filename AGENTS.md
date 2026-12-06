# ByteScope — Agent & Codex Worker Contract

ByteScope is a zero-backend, local-first visual binary X-ray workbench.
Every file format plugin is auto-discovered via `import.meta.glob('../formats/*/index.ts')` in `src/core/registry.ts`.

## Strict Isolation Rules (Required for Parallel Worktrees)
1. **Touch ONLY `src/formats/<slug>/**`.** Never edit `src/core/**`, `src/components/**`, `src/App.tsx`, `package.json`, or any other format folder.
2. **Export `export const format: FormatPlugin`** from `src/formats/<slug>/index.ts`.
3. **Zero-copy parsing:** Parse directly from `Uint8Array` / `DataView`. Never throw on truncated, corrupted, or adversarial inputs—always return a valid `ParsedFile` with `FormatDiagnostic` warnings/errors pointing to the offending byte offsets.
4. **Inclusive byte bounds:** Every `ByteRegion` uses inclusive `[start, end]` offsets where `0 <= start <= end < bytes.length`.
5. **Bespoke visual `Lens.tsx`:** Build an interactive SVG/Canvas or structured visual diagram synced bi-directionally with `selection` and `onSelect` (never a raw JSON dump). Use CSS variables (`var(--text)`, `var(--muted)`, `var(--surface)`, `var(--surface-2)`, `var(--border)`, `var(--accent)`, `var(--c1)`..`var(--c8)`) and `color-mix(in oklab, ...)` so light and dark modes both look sharp.
6. **At least 2 realistic `SampleFixture` builders** in `sample.ts`:
   - Sample 1: Canonical healthy specimen for the format.
   - Sample 2: Forensic / bloated / corrupted / polyglot edge-case specimen that triggers at least one meaningful `FormatDiagnostic`.
7. **Mandatory Vitest suite:** Write `src/formats/<slug>/__tests__/parser.test.ts` testing:
   - `detect()` positive & negative cases
   - Exact byte offsets and decoded fields for Sample 1
   - Forensic diagnostic(s) for Sample 2
   - Truncation/empty-buffer resilience (never throws for slices `0..N`)

## Verification Before Finishing
Run both commands and confirm zero errors:
```bash
npx vitest run src/formats/<slug>
npx tsc --noEmit
```
