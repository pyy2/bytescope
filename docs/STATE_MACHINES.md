# ByteScope — State Machines, Invariants, Transition Tables & Bug Audit

This document catalogs every explicit and implicit state machine in **ByteScope**, defines their formal states, invariants, and transition tables, records every confirmed reachable invalid state / concurrency / retry bug discovered during code audit (with exact `file:line` evidence), and tracks the prioritized issue fixes and regression tests.

---

## 1. State Machine Inventory

| ID | Name | Kind | Primary File(s) | State Carrier(s) |
| :--- | :--- | :--- | :--- | :--- |
| **SM-1** | Document & File Loader | Implicit (Async + Sync) | `src/App.tsx` | `loaded` (`loadId`, `bytes`, `originalBytes`, `sampleKey`, `formatHint`), `loadSeqRef`, `isLoadingFile`, `loadError`, `<input type="file">` |
| **SM-2** | Drag-and-Drop Overlay | Explicit Boolean FSM | `src/App.tsx` | `isDragging`, `window` `dragend`/`blur` listeners |
| **SM-3** | Byte & Region Selection | Explicit (`SelectionState`) | `src/App.tsx`, `src/components/HexViewport.tsx`, `src/formats/*/Lens.tsx` | `selection` (`regionId`, `activeBytes`, `hoverByte`), derived `selectedRegion`, `effectiveRegionId`, `normalizedSelection` |
| **SM-4** | Sample Filter & Roving-Tabindex Tablist | Implicit UI / A11y FSM | `src/App.tsx` | `sampleFilter`, `aiOnly`, `visibleSamples`, `loaded.sampleKey`, `rovingTabIdx` |
| **SM-5** | Virtualized Hex Viewport & Byte Patcher | Implicit Viewport FSM | `src/components/HexViewport.tsx` | `scrollTop`, `effectiveScrollTop`, `jumpText`, `patchText`, `selectedByteIdx` |
| **SM-6** | Stateful Format Lens Lifecycle | Implicit Sub-Component FSM | `src/App.tsx`, `src/formats/{midi,ico,flac,elf,pdb,msgpack}/Lens.tsx` | `<LensComponent key={loaded.loadId} />`, per-lens `useState` / `URL.createObjectURL` |
| **SM-7** | Parallel Worktree Swarm Orchestrator | Explicit Concurrent Pipeline FSM | `scripts/swarm.mjs` | `queue`, `running`, `activeChildren`, per-worker `settled`, git worktree + branch lifecycle |

---

## 2. Formal Specifications, Invariants & Transition Tables

### SM-1: Document & File Loader (`src/App.tsx`)

- **States:** `EMPTY`, `SAMPLE_CLEAN`, `SAMPLE_PATCHED`, `USER_LOADING`, `USER_CLEAN`, `USER_PATCHED`, `LOAD_ERROR` (orthogonal alert state over last valid document).
- **Invariants:**
  - `INV-1.1` **(Monotonic Last-Write-Wins):** Every `loadSample` or `loadUserFile` increments `loadSeqRef.current`. An async `file.arrayBuffer()` completion or rejection with `seq !== loadSeqRef.current` MUST be discarded.
  - `INV-1.2` **(Retryability):** Selecting the same file path twice in `<input id="file-upload">` MUST fire `onChange` both times (`e.currentTarget.value = ''`).
  - `INV-1.3` **(Stable Format Lock During Surgery):** Patching bytes (`handleEditByte`) or resetting (`resetEdits`) preserves `loadId` and `formatHint` (locked to the initial non-`raw` detected format on user file load), preventing magic-byte edits from evicting the active format lens.
  - `INV-1.4` **(Diff Coherence):** `loaded.bytes.length === loaded.originalBytes.length`, and `modifiedOffsets.size === 0` iff every byte matches `originalBytes`.

```mermaid
stateDiagram-v2
  [*] --> SAMPLE_CLEAN
  SAMPLE_CLEAN --> SAMPLE_PATCHED : PATCH_BYTE (diff > 0)
  SAMPLE_PATCHED --> SAMPLE_CLEAN : RESET_EDITS / PATCH_BYTE (diff == 0)
  SAMPLE_CLEAN --> USER_LOADING : OPEN_OR_DROP_FILE (seq++)
  SAMPLE_PATCHED --> USER_LOADING : OPEN_OR_DROP_FILE (seq++)
  USER_LOADING --> USER_CLEAN : ARRAY_BUFFER_OK [seq == current]
  USER_LOADING --> LOAD_ERROR : ARRAY_BUFFER_ERR [seq == current]
  USER_LOADING --> SAMPLE_CLEAN : LOAD_SAMPLE (seq++, cancels stale load)
  USER_CLEAN --> USER_PATCHED : PATCH_BYTE (diff > 0)
  USER_PATCHED --> USER_CLEAN : RESET_EDITS / PATCH_BYTE (diff == 0)
  USER_CLEAN --> USER_LOADING : OPEN_OR_DROP_FILE (seq++)
  USER_PATCHED --> USER_LOADING : OPEN_OR_DROP_FILE (seq++)
```

| Current State | Event / Trigger | Guard | Next State | Side Effects |
| :--- | :--- | :--- | :--- | :--- |
| Any | `LOAD_SAMPLE(key)` | `key` in `allSamples` | `SAMPLE_CLEAN` | `seq = ++loadSeqRef.current`; reset `selection`, `isLoadingFile=false`, `loadError=null`; `loadId=seq` |
| Any | `LOAD_USER_FILE(file)` | — | `USER_LOADING` | `seq = ++loadSeqRef.current`; `isLoadingFile=true`, `loadError=null`; clear `<input>.value` |
| `USER_LOADING` | `arrayBuffer()` resolves | `seq === loadSeqRef.current` | `USER_CLEAN` | Lock `formatHint` to initial non-`raw` detected plugin; `loadId=seq`; reset `selection`; `isLoadingFile=false` |
| `USER_LOADING` | `arrayBuffer()` resolves | `seq !== loadSeqRef.current` | *(unchanged)* | Discard stale buffer (prevents out-of-order overwrite) |
| `USER_LOADING` | `arrayBuffer()` rejects | `seq === loadSeqRef.current` | `LOAD_ERROR` (keeps prior doc) | `isLoadingFile=false`; set `loadError` alert |
| `*_CLEAN` / `*_PATCHED` | `PATCH_BYTE(offset, val)` | `0 <= offset < bytes.length` | `*_PATCHED` or `*_CLEAN` | Clone `bytes`, write `val & 0xff`; preserve `loadId` and `formatHint` |
| `*_PATCHED` | `RESET_EDITS` | — | `*_CLEAN` | Restore `bytes` from `originalBytes`; preserve `loadId` |

---

### SM-2: Drag-and-Drop Overlay (`src/App.tsx`)

- **States:** `IDLE` (`isDragging === false`), `DRAGGING` (`isDragging === true`).
- **Invariants:**
  - `INV-2.1` **(Files-Only Guard):** Non-file drags (e.g., dragging selected text) MUST NOT enter `DRAGGING`.
  - `INV-2.2` **(No Child-Boundary Flicker):** Crossing between child DOM elements inside the root container MUST NOT leave `DRAGGING`.
  - `INV-2.3` **(Bounded Liveness):** Any `drop`, root exit (`!currentTarget.contains(relatedTarget)`), `window.dragend`, or `window.blur` MUST return to `IDLE`.

| Current State | Event | Guard | Next State |
| :--- | :--- | :--- | :--- |
| `IDLE` | `dragenter` / `dragover` | `isFileDrag(dataTransfer)` | `DRAGGING` |
| `IDLE` | `dragenter` / `dragover` | `!isFileDrag(dataTransfer)` | `IDLE` |
| `DRAGGING` | `dragleave` | `currentTarget.contains(relatedTarget)` | `DRAGGING` |
| `DRAGGING` | `dragleave` | `!relatedTarget \|\| !currentTarget.contains(relatedTarget)` | `IDLE` |
| `DRAGGING` | `drop` / `window.dragend` / `window.blur` | — | `IDLE` (and `loadUserFile` if file dropped) |

---

### SM-3: Byte & Region Selection (`src/App.tsx`, `src/components/HexViewport.tsx`, `src/formats/sqlite/Lens.tsx`)

- **States:** `DEFAULT_REGION` (`selection.regionId === null`), `EXPLICIT_REGION` (`regionId` exists in `sortedRegions`), `BYTE_LOCKED` (`activeBytes.length > 0`), plus ephemeral `hoverByte: number | null`.
- **Invariants:**
  - `INV-3.1` **(Bounds Safety):** Every `b` in `normalizedSelection.activeBytes` and non-null `hoverByte` satisfies `0 <= b < loaded.bytes.length`.
  - `INV-3.2` **(Region Agreement):** `effectiveRegionId === (selectedRegion?.id ?? null)` at all times, even after live byte surgery removes a previously selected region ID.
  - `INV-3.3` **(Hover Isolation):** Pointer hover (`onMouseEnter`) updates ONLY `hoverByte`, never mutating committed `regionId` or `activeBytes`; `onMouseLeave` resets `hoverByte` to `null`.

| Current State | Event | Guard | Next State |
| :--- | :--- | :--- | :--- |
| Any | Click byte `idx` in `HexViewport` | `0 <= idx < bytes.length` | `regionId = findRegionAtOffset(idx)`, `activeBytes = [idx]`, `hoverByte = idx` |
| Any | Hover byte `idx` in `HexViewport` | `0 <= idx < bytes.length` | `hoverByte = idx` (`regionId` and `activeBytes` unchanged) |
| Any | Pointer leaves `HexViewport` | — | `hoverByte = null` |
| Any | Click diagnostic `[start..end]` | `bytes.length > 0` | Clamp `[start..end]` to `[0, bytes.length - 1]`; set `regionId` & `activeBytes` |
| `EXPLICIT_REGION` | `PATCH_BYTE` removes `regionId` | `regionId` not in `sortedRegions` | `selectedRegion` and `effectiveRegionId` both fall back atomically to `parsed.regions[0]` |

---

### SM-4: Sample Filter & Roving-Tabindex Tablist (`src/App.tsx`)

- **States:** `SELECTED_VISIBLE` (`loaded.sampleKey` present in `visibleSamples`), `SELECTED_HIDDEN_OR_USER_FILE` (`loaded.sampleKey` absent from `visibleSamples`), `EMPTY_FILTER` (`visibleSamples.length === 0`).
- **Invariants:**
  - `INV-4.1` **(WAI-ARIA Tablist Reachability):** Whenever `visibleSamples.length > 0`, **exactly one** visible tab has `tabIndex === 0` (`rovingTabIdx = activeVisibleTabIdx >= 0 ? activeVisibleTabIdx : 0`).
  - `INV-4.2` **(Keyboard Navigation):** `ArrowLeft`, `ArrowRight`, `Home`, and `End` navigate relative to the currently focused tab (or `rovingTabIdx`), even when `loaded.sampleKey` is `null` or filtered out.

| Current State | Event | Guard | Next State |
| :--- | :--- | :--- | :--- |
| `SELECTED_VISIBLE` | Filter / `AI / HF Models` hides active sample | `visibleSamples.length > 0` | `SELECTED_HIDDEN_OR_USER_FILE` (`rovingTabIdx = 0`, `aria-selected="false"` on all) |
| `SELECTED_HIDDEN_OR_USER_FILE` | `ArrowRight` / `ArrowLeft` / `Home` / `End` | `visibleSamples.length > 0` | `SELECTED_VISIBLE` (loads target sample, focuses tab) |
| Any | Filter matches 0 samples | `visibleSamples.length === 0` | `EMPTY_FILTER` (keydown no-ops cleanly) |

---

### SM-5: Virtualized Hex Viewport & Byte Patcher (`src/components/HexViewport.tsx`)

- **States:** `UNARMED` (`selectedByteIdx === null`), `ARMED` (`0 <= selectedByteIdx < bytes.length`).
- **Invariants:**
  - `INV-5.1` **(Non-Blank Window):** `effectiveScrollTop = Math.min(scrollTop, Math.max(0, totalHeight - VIEWPORT_HEIGHT))` guarantees `0 <= startRow <= endRow < totalRows` on every render, even immediately after switching from a large file to a tiny file.
  - `INV-5.2` **(Scroll Reset on New File):** `resetKey` (`loaded.loadId`) resets `scrollTop` to `0` on file switch while preserving scroll position during in-place byte patches.

---

### SM-6: Stateful Format Lens Lifecycle (`src/App.tsx`, `src/formats/*/Lens.tsx`)

- **States:** `MOUNTED(loadId)` — keyed by `loaded.loadId`.
- **Invariants:**
  - `INV-6.1` **(Per-File State Isolation):** Loading a new file (`loadSample` / `loadUserFile`) increments `loadId`, remounting `<LensComponent key={loaded.loadId} />` so per-file UI state (`MidiLens.hiddenTracks`, `MsgpackLens.pageChoice`, preview Blob URLs) never leaks across files of the same format.
  - `INV-6.2` **(Edit Continuity):** In-place byte edits (`handleEditByte`, `resetEdits`) preserve `loadId`, keeping lens UI state intact while live-updating parsed views.

---

### SM-7: Parallel Worktree Swarm Orchestrator (`scripts/swarm.mjs`)

- **States:** `PREFLIGHT` → `QUEUED` → `WORKTREE_READY` → `CODEX_RUNNING` → `ISOLATION_CHECK` → `VERIFYING` → `COMMITTED` → `MERGED` | `FAILED` | `ABORTED`.
- **Invariants:**
  - `INV-7.1` **(Unique Slug Ownership):** `deduplicateQueue` guarantees at most one worker owns `.worktrees/<slug>` and `feat/format-<slug>` concurrently.
  - `INV-7.2` **(Single-Settlement Worker Promise):** `settled` guard ensures `child.on('error')` and `child.on('close')` resolve `runWorker` at most once without unhandled exceptions.
  - `INV-7.3` **(Main Branch Preflight):** When `--merge` is enabled, `validatePreflight` verifies `ROOT` is on `main` before spawning workers.
  - `INV-7.4` **(Signal Cleanup):** `SIGINT`/`SIGTERM` terminates every tracked process in `activeChildren`.

---

## 3. Confirmed Reachable Invalid States & Bugs Found (Pre-Fix Evidence)

| Bug ID | Priority | SM | Pre-Fix Evidence (`file:line`) | Reachable Invalid State / Concurrency or Retry Trace |
| :--- | :---: | :---: | :--- | :--- |
| **BUG-1A** | **P0 / High** | SM-1 | `src/App.tsx:156-167, 198, 231` | **Async stale-overwrite race & unhandled rejection:** Start loading slow file `A` (`await file.arrayBuffer()`), then click sample `B` (or drop fast file `B`). When `A` resolves later, it overwrites `B`. If `arrayBuffer()` rejects, `void loadUserFile(file)` leaks an unhandled rejection with no UI error state. |
| **BUG-3A** | **P0 / High** | SM-3 | `src/components/HexViewport.tsx:145-150`, `src/formats/sqlite/Lens.tsx:27` | **Hover hijacks selected region (split-brain state):** Click byte `0x0039` (`tEXt` chunk) to arm `Patch 0x0039`, then move cursor upward across `IHDR`/`Signature` toward the `Patch` input. `onMouseEnter` overwrites `selection.regionId` to `Signature` while `activeBytes` and `Patch 0x0039` stay on `tEXt`; exiting the grid never clears `hoverByte`. |
| **BUG-3B** | **P0 / High** | SM-3 | `src/App.tsx:104-106, 373-382` | **Dangling `effectiveRegionId` & OOB diagnostic jump:** Patching byte `0x0001` in `evidence.png` removes `chunk-4` from `parsed.regions`, yet `effectiveRegionId` stays `'chunk-4'` while `selectedRegion` falls back to `parsed.regions[0]`, dimming all hex bytes and `BloatBar` slices. `DiagnosticsPanel.onJump` does not clamp offsets to `[0, bytes.length - 1]`. |
| **BUG-7A** | **P1 / High** | SM-7 | `scripts/swarm.mjs:30, 119-128, 220-224, 253-259` | **Duplicate-slug worktree collision, uncaught `spawn` error & orphan children:** `--formats png,png --concurrency 2` runs two workers concurrently on `.worktrees/png`, where Worker 2 deletes Worker 1's active worktree. Missing `child.on('error')` crashes the orchestrator on `ENOENT`; missing `SIGINT`/`SIGTERM` cleanup orphans running `codex` processes; missing `main` branch preflight fails mid-merge. |
| **BUG-1B** | **P1 / Medium** | SM-1 | `src/App.tsx:225-233` | **Same-file retry dead-end:** Opening `model.pt` via `<input type="file">`, patching bytes or switching to a sample, then selecting the exact same `model.pt` again fires no `change` event because `input.value` was never cleared. |
| **BUG-1C** | **P1 / Medium** | SM-1 | `src/App.tsx:83-89, 159-165` | **Asymmetric lens eviction on byte surgery:** Patching magic byte `0x00` of a user-uploaded `.gguf` file (`formatHint: null`) evicts `GgufLens` into `RawBinaryLens`, whereas built-in samples keep `GgufLens` active. |
| **BUG-2A** | **P1 / Medium** | SM-2 | `src/App.tsx:189-199` | **Stuck `DRAGGING` overlay & child flicker:** Dragging selected text inside the page triggers `onDragOver` → `isDragging = true`, and releasing without leaving the root `<div>` leaves the drop overlay stuck permanently. Crossing child elements fires bubbling `dragleave` → violent flicker. |
| **BUG-4A** | **P1 / Medium** | SM-4 | `src/App.tsx:169-182, 277-293` | **Keyboard focus trap in tablist:** Opening a user file (`sampleKey === null`) or toggling `AI / HF Models` while a non-AI sample is active sets `tabIndex={-1}` on every visible tab and disables `ArrowLeft`/`ArrowRight`/`Home`/`End`. |
| **BUG-5A** | **P1 / Medium** | SM-5 | `src/components/HexViewport.tsx:36, 75-77` | **Blank virtual hex viewport after shrinking file:** Scrolling deep in a large file (`scrollTop = 53248`) and switching to a tiny/0-region file leaves `startRow > endRow`, rendering 0 hex rows. |
| **BUG-6A** | **P1 / Medium** | SM-6 | `src/App.tsx:350`, `src/formats/midi/Lens.tsx:39` | **Stale per-file lens state across same-format switch:** Hiding tracks in `MidiLens` on `song1.mid` persists into `song2.mid` because `MidiLens` is never remounted. |

---

## 4. Prioritized Issue Grouping & Fix Ledger

| Issue | Priority | Grouped Bugs | Root-Cause Fix | Regression Tests | Status |
| :--- | :---: | :--- | :--- | :--- | :---: |
| **ISS-1** | **P0 / High** | `BUG-1A`, `BUG-1B`, `BUG-1C`, `BUG-6A` | Added `loadSeqRef` generation guard, `try/catch` `loadError` alert + `isLoadingFile`, `<input>.value = ''` reset, initial `formatHint` lock on user file load, and `key={loaded.loadId}` on `<LensComponent>`. | `src/core/__tests__/stateMachines.test.tsx` (`SM-1` & `SM-6` suite) | **RESOLVED** |
| **ISS-2** | **P0 / High** | `BUG-3A`, `BUG-3B` | Isolated `onMouseEnter` to `{ hoverByte }` only + `onMouseLeave` clear; removed hover region overwrite in `SqliteLens`; derived `effectiveRegionId` from `selectedRegion?.id`; clamped `activeBytes`/`hoverByte` and `DiagnosticsPanel.onJump` to `[0, bytes.length - 1]`. | `src/core/__tests__/stateMachines.test.tsx` (`SM-3` suite) | **RESOLVED** |
| **ISS-3** | **P1 / Medium** | `BUG-2A` | Added `isFileDrag(dataTransfer)` guard, `currentTarget.contains(relatedTarget)` check on `dragleave`, and `window` `dragend`/`blur` cleanup listeners. | `src/core/__tests__/stateMachines.test.tsx` (`SM-2` suite) | **RESOLVED** |
| **ISS-4** | **P1 / Medium** | `BUG-4A`, `BUG-5A` | Added `rovingTabIdx` fallback (`0`) + focus-based `handleTabKeyDown`; clamped `effectiveScrollTop` in `HexViewport` and reset scroll on `resetKey={loaded.loadId}`. | `src/core/__tests__/stateMachines.test.tsx` (`SM-4` & `SM-5` suite) | **RESOLVED** |
| **ISS-5** | **P1 / High** | `BUG-7A` | Deduplicated `--formats` & queue slugs, added `validatePreflight` `main` branch guard, single-settlement `child.on('error')` handler, and `SIGINT`/`SIGTERM` `activeChildren` cleanup in `scripts/swarm.mjs`. | `src/core/__tests__/swarmStateMachine.test.ts` (`SM-7` suite) | **RESOLVED** |
