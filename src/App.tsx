import React, { useMemo, useState } from 'react';
import { FileUp, Lock, Layers } from 'lucide-react';
import { detectFormat, getAllFormats } from './core/registry';
import { findRegionAtOffset, flattenRegions, formatByteSize, hexOffset, regionColorVar } from './core/rangeIndex';
import type { SelectionState } from './core/types';
import { HexViewport } from './components/HexViewport';
import { BloatBar } from './components/BloatBar';
import { DiagnosticsPanel } from './components/DiagnosticsPanel';

interface LoadedFile {
  fileName: string;
  bytes: Uint8Array;
  sampleKey: string | null;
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

  const [loaded, setLoaded] = useState<LoadedFile>(() => {
    const first = allSamples[0];
    if (first) {
      return {
        fileName: first.sample.fileName,
        bytes: first.sample.build(),
        sampleKey: first.key,
      };
    }
    return { fileName: 'empty.bin', bytes: new Uint8Array(0), sampleKey: null };
  });

  const [isDragging, setIsDragging] = useState(false);

  const plugin = useMemo(
    () => detectFormat(loaded.bytes, loaded.fileName),
    [loaded.bytes, loaded.fileName],
  );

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

  const effectiveRegionId = selection.regionId ?? parsed.regions[0]?.id ?? null;
  const selectedRegion =
    sortedRegions.find((r) => r.id === effectiveRegionId) ?? parsed.regions[0] ?? null;

  const updateSelection = (next: Partial<SelectionState>) => {
    setSelection((prev) => ({ ...prev, ...next }));
  };

  const loadSample = (key: string) => {
    const found = allSamples.find((s) => s.key === key);
    if (!found) return;
    setLoaded({
      fileName: found.sample.fileName,
      bytes: found.sample.build(),
      sampleKey: found.key,
    });
    setSelection({ regionId: null, activeBytes: [], hoverByte: null });
  };

  const loadUserFile = async (file: File) => {
    const buf = await file.arrayBuffer();
    setLoaded({
      fileName: file.name,
      bytes: new Uint8Array(buf),
      sampleKey: null,
    });
    setSelection({ regionId: null, activeBytes: [], hoverByte: null });
  };

  const handleTabKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIdx = allSamples.findIndex((s) => s.key === loaded.sampleKey);
    if (currentIdx === -1) return;
    let nextIdx = currentIdx;
    if (e.key === 'ArrowRight') nextIdx = (currentIdx + 1) % allSamples.length;
    else if (e.key === 'ArrowLeft') nextIdx = (currentIdx - 1 + allSamples.length) % allSamples.length;
    else if (e.key === 'Home') nextIdx = 0;
    else if (e.key === 'End') nextIdx = allSamples.length - 1;
    else return;
    e.preventDefault();
    loadSample(allSamples[nextIdx].key);
    const btn = e.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]')[nextIdx];
    btn?.focus();
  };

  const LensComponent = plugin.Lens;

  return (
    <div
      className="min-h-screen flex flex-col"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={(e) => {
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
                const file = e.target.files?.[0];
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
        <div
          role="tablist"
          aria-label="Sample binary specimens"
          onKeyDown={handleTabKeyDown}
          className="max-w-7xl mx-auto flex items-center gap-1 overflow-x-auto whitespace-nowrap"
        >
          {allSamples.map((item) => {
            const isSelected = loaded.sampleKey === item.key;
            return (
              <button
                key={item.key}
                type="button"
                role="tab"
                id={`tab-${item.key}`}
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                onClick={() => loadSample(item.key)}
                className="px-3 py-2 text-xs font-mono cursor-pointer shrink-0"
              >
                {item.sample.fileName}
              </button>
            );
          })}
        </div>
      </nav>

      <main className="flex-1 max-w-7xl w-full mx-auto p-4 space-y-4">
        {isDragging && (
          <div className="rounded-lg border-2 border-dashed border-[var(--accent)] bg-[var(--surface-2)] p-6 text-center text-sm font-medium">
            Drop any binary file here to inspect it locally
          </div>
        )}

        {/* Active file banner */}
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-center gap-2">
            <span className="font-mono font-semibold text-sm">{loaded.fileName}</span>
            <span className="px-2 py-0.5 rounded bg-[var(--surface-2)] border border-[var(--border)] font-mono">
              {parsed.formatName}
            </span>
            <span className="text-[var(--muted)] font-mono">
              {formatByteSize(loaded.bytes.length)}
            </span>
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
                bytes={loaded.bytes}
                parsed={parsed}
                selection={{ ...selection, regionId: effectiveRegionId }}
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
                const reg = findRegionAtOffset(sortedRegions, start);
                const bytesList: number[] = [];
                const limit = Math.min(end ?? start, start + 15);
                for (let b = start; b <= limit; b++) bytesList.push(b);
                updateSelection({
                  regionId: reg?.id ?? null,
                  activeBytes: bytesList,
                });
              }}
            />
          </div>

          {/* Right: Virtualized Hex Map + Decoded Fields Table */}
          <div className="lg:col-span-6 space-y-4 isolated-pane min-w-0">
            <HexViewport
              bytes={loaded.bytes}
              regions={parsed.regions}
              selection={{ ...selection, regionId: effectiveRegionId }}
              onSelect={updateSelection}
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
