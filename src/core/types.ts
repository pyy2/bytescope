import type { ComponentType } from 'react';

export type ColorIndex = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8;

export type RegionCategory =
  | 'header'
  | 'metadata'
  | 'index'
  | 'payload'
  | 'padding'
  | 'trailer'
  | 'code';

export interface DecodedField {
  key: string;
  value: string;
  offset?: number;
  length?: number;
}

export interface ByteRegion {
  id: string;
  name: string;
  /** Inclusive start byte offset */
  start: number;
  /** Inclusive end byte offset */
  end: number;
  colorIndex: ColorIndex;
  category: RegionCategory;
  summary: string;
  fields?: DecodedField[];
  children?: ByteRegion[];
}

export interface FormatDiagnostic {
  severity: 'info' | 'warning' | 'error';
  code: string;
  message: string;
  start?: number;
  end?: number;
}

export interface BloatSlice {
  label: string;
  bytes: number;
  colorIndex: ColorIndex;
  regionId?: string;
  hint?: string;
}

export interface ParsedFile {
  formatId: string;
  formatName: string;
  summary: string;
  regions: ByteRegion[];
  diagnostics: FormatDiagnostic[];
  bloat: BloatSlice[];
  data?: unknown;
}

export interface SelectionState {
  regionId: string | null;
  activeBytes: number[];
  hoverByte: number | null;
}

export interface LensProps {
  bytes: Uint8Array;
  parsed: ParsedFile;
  selection: SelectionState;
  onSelect: (next: Partial<SelectionState>) => void;
}

export interface SampleFixture {
  id: string;
  name: string;
  fileName: string;
  description: string;
  build: () => Uint8Array;
}

export interface FormatPlugin {
  id: string;
  name: string;
  extensions: string[];
  tagline: string;
  detect: (bytes: Uint8Array, fileName?: string) => boolean;
  parse: (bytes: Uint8Array, fileName?: string) => ParsedFile;
  Lens: ComponentType<LensProps>;
  samples: SampleFixture[];
}
