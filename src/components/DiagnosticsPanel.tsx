import React from 'react';
import { AlertTriangle, Info, ShieldAlert } from 'lucide-react';
import type { FormatDiagnostic } from '../core/types';
import { hexOffset } from '../core/rangeIndex';

interface DiagnosticsPanelProps {
  diagnostics: FormatDiagnostic[];
  onJump: (start: number, end?: number) => void;
}

export const DiagnosticsPanel: React.FC<DiagnosticsPanelProps> = ({ diagnostics, onJump }) => {
  return (
    <section
      aria-label="Forensics and structural diagnostics"
      className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-3 space-y-2"
    >
      <div className="flex items-center justify-between text-xs">
        <h2 className="font-semibold tracking-wide uppercase">Forensics &amp; Diagnostics</h2>
        <span className="font-mono text-[var(--muted)]">
          {diagnostics.length === 0 ? 'Clean' : `${diagnostics.length} finding${diagnostics.length === 1 ? '' : 's'}`}
        </span>
      </div>

      {diagnostics.length === 0 ? (
        <p className="text-xs text-[var(--muted)]">
          No structural anomalies, trailing polyglot payloads, or bloat warnings detected.
        </p>
      ) : (
        <ul className="space-y-1.5 text-xs">
          {diagnostics.map((d, idx) => {
            const Icon =
              d.severity === 'error'
                ? ShieldAlert
                : d.severity === 'warning'
                  ? AlertTriangle
                  : Info;
            const color =
              d.severity === 'error'
                ? 'var(--c6)'
                : d.severity === 'warning'
                  ? 'var(--c5)'
                  : 'var(--c1)';
            return (
              <li
                key={`${d.code}-${idx}`}
                className="flex items-start justify-between gap-2 p-2 rounded bg-[var(--surface-2)] border border-[var(--border)]"
              >
                <div className="flex items-start gap-2 min-w-0">
                  <Icon className="w-4 h-4 shrink-0 mt-0.5" style={{ color }} aria-hidden="true" />
                  <div className="min-w-0">
                    <span className="font-mono font-semibold uppercase mr-1.5" style={{ color }}>
                      [{d.severity}] {d.code}
                    </span>
                    <span>{d.message}</span>
                  </div>
                </div>
                {d.start !== undefined && (
                  <button
                    type="button"
                    onClick={() => onJump(d.start!, d.end)}
                    className="shrink-0 px-2 py-0.5 rounded font-mono text-xs border border-[var(--border)] bg-[var(--surface)] hover:border-[var(--accent)] cursor-pointer"
                  >
                    {hexOffset(d.start)}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
};
