import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileUp, Lock, Layers, RotateCcw } from 'lucide-react';
import { detectFormat, getAllFormats } from './core/registry';
import { findRegionAtOffset, flattenRegions, formatByteSize, hexOffset, regionColorVar } from './core/rangeIndex';
import type { SelectionState } from './core/types';
import { HexViewport } from './components/HexViewport';
import { BloatBar } from './components/BloatBar';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';
import { EntropyMinimap } from './components/EntropyMinimap';

const AI_MODEL_FORMAT_IDS = new Set([
  'gguf',
  'safetensors',
  'pickle',
  'pytorch',
  'onnx',
  'keras',
  'tflite',
  'npy',
]);

interface LoadedFile {
  loadId: number;
  fileName: string;
  bytes: Uint8Array;
  originalBytes: Uint8Array;
  sampleKey: string | null;
  formatHint: string | null;
}

function isFileDrag(dt: DataTransfer | null): boolean {
  return Boolean(dt && Array.from(dt.types ?? []).includes('Files'));
}

export const App: React.FC = () => {
  const formats = useMemo(() => getAllFormats(), []);
  const allSamples = useMemo(
    () =>
      formats.flatMap((fmt) =>
        fmt.samples.map((s) => ({
          key: `${fmt.id}:${s.id}`,
          formatId: fmt.id,
          formatName: fmt.name,
          sample: s,
        })),
      ),
    [formats],
  );

  const loadSeqRef = useRef(1);

  const [loaded, setLoaded] = useState<LoadedFile>(() => {
    const first = allSamples[0];
    if (first) {
      const built = first.sample.build();
      return {
        loadId: 1,
        fileName: first.sample.fileName,
        bytes: built,
        originalBytes: new Uint8Array(built),
        sampleKey: first.key,
        formatHint: first.formatId,
      };
    }
    return {
      loadId: 1,
      fileName: 'empty.bin',
      bytes: new Uint8Array(0),
      originalBytes: new Uint8Array(0),
      sampleKey: null,
      formatHint: null,
    };
  });

  const [sampleFilter, setSampleFilter] = useState('');
  const [aiOnly, setAiOnly] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    const clearDrag = () => setIsDragging(false);
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('blur', clearDrag);
    return () => {
      window.removeEventListener('dragend', clearDrag);
      window.removeEventListener('blur', clearDrag);
    };
  }, []);

  const visibleSamples = useMemo(() => {
    const q = sampleFilter.trim().toLowerCase();
    return allSamples.filter((item) => {
      if (aiOnly && !AI_MODEL_FORMAT_IDS.has(item.formatId)) return false;
      if (!q) return true;
      return (
        item.sample.fileName.toLowerCase().includes(q) ||
        item.formatName.toLowerCase().includes(q) ||
        item.formatId.toLowerCase().includes(q)
      );
    });
  }, [allSamples, sampleFilter, aiOnly]);

  const plugin = useMemo(() => {
    if (loaded.formatHint) {
      const hinted = formats.find((f) => f.id === loaded.formatHint);
      if (hinted) return hinted;
    }
    return detectFormat(loaded.bytes, loaded.fileName);
  }, [formats, loaded.bytes, loaded.fileName, loaded.formatHint]);

  const parsed = useMemo(
    () => plugin.parse(loaded.bytes, loaded.fileName),
    [plugin, loaded.bytes, loaded.fileName],
  );

  const sortedRegions = useMemo(() => flattenRegions(parsed.regions), [parsed.regions]);

  const [selection, setSelection] = useState<SelectionState>({
    regionId: null,
    activeBytes: [],
    hoverByte: null,
  });

  const explicitRegion = selection.regionId
    ? sortedRegions.find((r) => r.id === selection.regionId) ?? null
    : null;
  const selectedRegion = explicitRegion ?? parsed.regions[0] ?? null;
  const effectiveRegionId = selectedRegion?.id ?? null;

  const sanitizedActiveBytes = useMemo(
    () =>
      selection.activeBytes.filter(
        (b) => Number.isInteger(b) && b >= 0 && b < loaded.bytes.length,
      ),
    [selection.activeBytes, loaded.bytes.length],
  );

  const sanitizedHoverByte =
    selection.hoverByte !== null &&
    Number.isInteger(selection.hoverByte) &&
    selection.hoverByte >= 0 &&
    selection.hoverByte < loaded.bytes.length
      ? selection.hoverByte
      : null;

  const normalizedSelection = useMemo<SelectionState>(
    () => ({
      regionId: effectiveRegionId,
      activeBytes: sanitizedActiveBytes,
      hoverByte: sanitizedHoverByte,
    }),
    [effectiveRegionId, sanitizedActiveBytes, sanitizedHoverByte],
  );

  const updateSelection = (next: Partial<SelectionState>) => {
    setSelection((prev) => ({ ...prev, ...next }));
  };

  const modifiedOffsets = useMemo(() => {
    const diffs = new Set<number>();
    const len = Math.min(loaded.bytes.length, loaded.originalBytes.length);
    for (let i = 0; i < len; i++) {
      if (loaded.bytes[i] !== loaded.originalBytes[i]) diffs.add(i);
    }
    return diffs;
  }, [loaded.bytes, loaded.originalBytes]);

  const handleEditByte = (offset: number, newValue: number) => {
    if (offset < 0 || offset >= loaded.bytes.length) return;
    const next = new Uint8Array(loaded.bytes);
    next[offset] = newValue & 0xff;
    setLoaded((prev) => ({ ...prev, bytes: next }));
  };

  const resetEdits = () => {
    setLoaded((prev) => ({ ...prev, bytes: new Uint8Array(prev.originalBytes) }));
  };

  const downloadBinary = () => {
    const blob = new Blob([new Uint8Array(loaded.bytes)], { type: 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = loaded.fileName;
    a.click();
    URL.revokeObjectURL(url);
  };

  const loadSample = (key: string) => {
    const found = allSamples.find((s) => s.key === key);
    if (!found) return;
    const seq = ++loadSeqRef.current;
    const built = found.sample.build();
    setIsLoadingFile(false);
    setLoadError(null);
    setLoaded({
      loadId: seq,
      fileName: found.sample.fileName,
      bytes: built,
      originalBytes: new Uint8Array(built),
      sampleKey: found.key,
      formatHint: found.formatId,
    });
    setSelection({ regionId: null, activeBytes: [], hoverByte: null });
  };

  const loadUserFile = async (file: File) => {
    const seq = ++loadSeqRef.current;
    setIsLoadingFile(true);
    setLoadError(null);
    try {
      const buf = await file.arrayBuffer();
      if (seq !== loadSeqRef.current) return;
      const bytes = new Uint8Array(buf);
      const detected = detectFormat(bytes, file.name);
      setLoaded({
        loadId: seq,
        fileName: file.name,
        bytes,
        originalBytes: new Uint8Array(bytes),
        sampleKey: null,
        formatHint: detected.id !== 'raw' ? detected.id : null,
      });
      setSelection({ regionId: null, activeBytes: [], hoverByte: null });
      setIsLoadingFile(false);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      setIsLoadingFile(false);
      setLoadError(err instanceof Error ? err.message : 'Failed to read file.');
    }
  };

  const activeVisibleTabIdx = visibleSamples.findIndex((s) => s.key === loaded.sampleKey);
  const rovingTabIdx = activeVisibleTabIdx >= 0 ? activeVisibleTabIdx : 0;

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (visibleSamples.length === 0) return;
    const tabs = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    const focusedIdx = tabs.indexOf(document.activeElement as HTMLButtonElement);
    const baseIdx = focusedIdx >= 0 ? focusedIdx : rovingTabIdx;
    let nextIdx = baseIdx;
    if (e.key === 'ArrowRight') nextIdx = (baseIdx + 1) % visibleSamples.length;
    else if (e.key === 'ArrowLeft') nextIdx = (baseIdx - 1 + visibleSamples.length) % visibleSamples.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = visibleSamples.length - 1;
    else return;
    e.preventDefault();
    loadSample(visibleSamples[nextIdx].key);
    tabs[nextIdx]?.focus();
  };

  const LensComponent = plugin.Lens;

  return (
    <div
      className="min-h-screen flex flex-col"
      onDragEnter={(e) => {
        if (!isFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragOver={(e) => {
        if (!isFileDrag(e.dataTransfer)) return;
        e.preventDefault();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        const next = e.relatedTarget as Node | null;
        if (!next || !e.currentTarget.contains(next)) {
          setIsDragging(false);
        }
      }}
      onDrop={(e) => {
        if (!isFileDrag(e.dataTransfer)) {
          setIsDragging(false);
          return;
        }
        e.preventDefault();
        setIsDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file) void loadUserFile(file);
      }}
    >
      <header className="border-b border-[var(--border)] bg-[var(--surface)] px-4 py-3">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Layers className="w-5 h-5 text-[var(--accent)]" aria-hidden="true" />
            <div>
              <h1 className="text-base font-bold leading-tight">ByteScope</h1>
              <p className="text-xs text-[var(--muted)]">
                Zero-backend visual binary X-ray · {formats.length} format lenses loaded
              </p>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--muted)]">
              <Lock className="w-3.5 h-3.5" aria-hidden="true" />
              100% local — files never leave your browser
            </span>
            <label
              htmlFor="file-upload"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium bg-[var(--accent)] text-white cursor-pointer hover:opacity-90"
            >
              <FileUp className="w-3.5 h-3.5" aria-hidden="true" />
              Open File
            </label>
            <input
              id="file-upload"
              type="file"
              className="sr-only"
              onChange={(e) => {
                const file = e.currentTarget.files?.[0];
                e.currentTarget.value = '';
                if (file) void loadUserFile(file);
              }}
            />
          </div>
        </div>
      </header>

      {/* Sample preset tab bar */}
      <nav
        aria-label="Built-in sample files"
        className="border-b border-[var(--border)] bg-[var(--surface)] px-4"
      >
        <div className="max-w-7xl mx-auto flex items-center gap-2">
          <div className="shrink-0 py-1.5 flex items-center gap-2">
            <label htmlFor="format-filter" className="sr-only">
              Filter sample files
            </label>
            <input
              id="format-filter"
              type="search"
              value={sampleFilter}
              onChange={(e) => setSampleFilter(e.target.value)}
              placeholder={`Filter ${formats.length} formats...`}
              className="w-36 sm:w-44 px-2 py-1 text-xs rounded border border-[var(--border)] bg-[var(--surface-2)]"
            />
            <button
              type="button"
              aria-pressed={aiOnly}
              onClick={() => setAiOnly((v) => !v)}
              className="px-2.5 py-1 text-xs font-medium rounded border cursor-pointer shrink-0"
              style={{
                borderColor: aiOnly ? 'var(--accent)' : 'var(--border)',
                backgroundColor: aiOnly
                  ? 'color-mix(in oklab, var(--accent) 18%, transparent)'
                  : 'var(--surface-2)',
              }}
            >
              AI / HF Models
            </button>
          </div>
          <div
            role="tablist"
            aria-label="Sample binary specimens"
            onKeyDown={handleTabKeyDown}
            className="flex-1 flex items-center gap-1 overflow-x-auto whitespace-nowrap"
          >
            {visibleSamples.map((item, idx) => {
              const isSelected = loaded.sampleKey === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  role="tab"
                  id={`tab-${item.key}`}
                  aria-selected={isSelected}
                  tabIndex={idx === rovingTabIdx ? 0 : -1}
                  onClick={() => loadSample(item.key)}
                  className="px-3 py-2 text-xs font-mono cursor-pointer shrink-0"
                >
                  {item.sample.fileName}
                </button>
              );
            })}
          </div>
        </div>
      </nav>

      <main className="flex-1 max-w-7xl w-full mx-auto p-4 space-y-4">
        {isDragging && (
          <div className="rounded-lg border-2 border-dashed border-[var(--accent)] bg-[var(--surface-2)] p-6 text-center text-sm font-medium">
            Drop any binary file here to inspect it locally
          </div>
        )}

        {loadError && (
          <div
            role="alert"
            className="flex items-center justify-between gap-2 rounded-lg border border-[var(--c6)] region-tint-6 px-3 py-2 text-xs"
          >
            <span>Failed to load file: {loadError}</span>
            <button
              type="button"
              onClick={() => setLoadError(null)}
              className="px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] cursor-pointer"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Active file banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-semibold text-sm">{loaded.fileName}</span>
            {isLoadingFile && (
              <span className="px-2 py-0.5 rounded bg-[var(--surface-2)] border border-[var(--border)] font-mono text-[var(--muted)]">
                Loading file…
              </span>
            )}
            <span className="px-2 py-0.5 rounded bg-[var(--surface-2)] border border-[var(--border)] font-mono">
              {parsed.formatName}
            </span>
            <span className="text-[var(--muted)] font-mono">
              {formatByteSize(loaded.bytes.length)}
            </span>
            {modifiedOffsets.size > 0 && (
              <>
                <span className="px-2 py-0.5 rounded font-mono border border-[var(--c5)] region-tint-5">
                  {modifiedOffsets.size} patched
                </span>
                <button
                  type="button"
                  onClick={resetEdits}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] cursor-pointer"
                >
                  <RotateCcw className="w-3 h-3" aria-hidden="true" />
                  Reset Edits
                </button>
              </>
            )}
            <button
              type="button"
              onClick={downloadBinary}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] cursor-pointer"
            >
              <Download className="w-3 h-3" aria-hidden="true" />
              Download Binary
            </button>
          </div>
          <p className="text-[var(--muted)]">{parsed.summary}</p>
        </div>

        {/* Main 2-column split */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start">
          {/* Left: Bespoke Visual Lens + Bloat + Forensics */}
          <div className="lg:col-span-6 space-y-4 isolated-pane min-w-0">
            <section
              aria-label={`${parsed.formatName} visual lens`}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3"
            >
              <LensComponent
                key={loaded.loadId}
                bytes={loaded.bytes}
                parsed={parsed}
                selection={normalizedSelection}
                onSelect={updateSelection}
              />
            </section>

            <BloatBar
              slices={parsed.bloat}
              totalBytes={loaded.bytes.length}
              selectedRegionId={effectiveRegionId}
              onSelectRegion={(regionId) => {
                const reg = sortedRegions.find((r) => r.id === regionId);
                updateSelection({
                  regionId,
                  activeBytes: reg ? [reg.start] : [],
                });
              }}
            />

            <DiagnosticsPanel
              diagnostics={parsed.diagnostics}
              onJump={(start, end) => {
                if (loaded.bytes.length === 0) return;
                const clampedStart = Math.max(0, Math.min(loaded.bytes.length - 1, start));
                const clampedEnd = Math.max(
                  clampedStart,
                  Math.min(loaded.bytes.length - 1, end ?? clampedStart, clampedStart + 15),
                );
                const reg = findRegionAtOffset(sortedRegions, clampedStart);
                const bytesList: number[] = [];
                for (let b = clampedStart; b <= clampedEnd; b++) bytesList.push(b);
                updateSelection({
                  regionId: reg?.id ?? null,
                  activeBytes: bytesList,
                });
              }}
            />
          </div>

          {/* Right: Entropy Minimap + Virtualized Hex Map + Decoded Fields Table */}
          <div className="lg:col-span-6 space-y-4 isolated-pane min-w-0">
            <EntropyMinimap
              bytes={loaded.bytes}
              regions={parsed.regions}
              activeByte={normalizedSelection.activeBytes[0] ?? normalizedSelection.hoverByte}
              onJumpOffset={(offset) => {
                if (loaded.bytes.length === 0) return;
                const clamped = Math.max(0, Math.min(loaded.bytes.length - 1, offset));
                const reg = findRegionAtOffset(sortedRegions, clamped);
                updateSelection({
                  regionId: reg?.id ?? null,
                  activeBytes: [clamped],
                  hoverByte: clamped,
                });
              }}
            />

            <HexViewport
              bytes={loaded.bytes}
              regions={parsed.regions}
              selection={normalizedSelection}
              onSelect={updateSelection}
              modifiedOffsets={modifiedOffsets}
              onEditByte={handleEditByte}
              resetKey={loaded.loadId}
            />

            {selectedRegion && (
              <section
                aria-label="Selected region decoded fields"
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className="inline-block w-2.5 h-2.5 rounded-full"
                      style={{ backgroundColor: regionColorVar(selectedRegion.colorIndex) }}
                      aria-hidden="true"
                    />
                    <h2 className="font-semibold">{selectedRegion.name}</h2>
                    <span className="font-mono text-[var(--muted)]">
                      {hexOffset(selectedRegion.start)}–{hexOffset(selectedRegion.end)} (
                      {selectedRegion.end - selectedRegion.start + 1} B)
                    </span>
                  </div>
                  <span className="font-mono uppercase text-[var(--muted)]">
                    {selectedRegion.category}
                  </span>
                </div>

                <p className="text-xs text-[var(--muted)]">{selectedRegion.summary}</p>

                {selectedRegion.fields && selectedRegion.fields.length > 0 && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs border-collapse">
                      <caption className="sr-only">
                        Decoded fields for {selectedRegion.name}
                      </caption>
                      <thead>
                        <tr className="border-b border-[var(--border)] text-left text-[var(--muted)]">
                          <th scope="col" className="py-1 pr-3 font-medium">
                            Field
                          </th>
                          <th scope="col" className="py-1 font-medium">
                            Decoded Value
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedRegion.fields.map((f, i) => (
                          <tr key={`${f.key}-${i}`} className="border-b border-[var(--border)]/50">
                            <td className="py-1 pr-3 font-mono text-[var(--muted)]">{f.key}</td>
                            <td className="py-1 font-mono">{f.value}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      </main>

      <footer className="border-t border-[var(--border)] bg-[var(--surface)] px-4 py-2 text-xs text-[var(--muted)]">
        <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
          <span>ByteScope v0.1 · Local-first binary anatomy workbench</span>
          <span>Drop any file or switch specimens above</span>
        </div>
      </footer>
    </div>
  );
};
