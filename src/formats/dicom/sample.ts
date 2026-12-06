import type { SampleFixture } from '../../core/types';

const explicitLittleEndian = '1.2.840.10008.1.2.1';
const secondaryCapture = '1.2.840.10008.5.1.4.1.1.7';
const instance = '2.25.241857392650432115001';
const encoder = new TextEncoder();

function word(value: number): number[] {
  return [value & 0xff, (value >>> 8) & 0xff];
}

function dword(value: number): number[] {
  return [...word(value), ...word(value >>> 16)];
}

// The fixtures use OB for binary values and short headers for their other VRs.
function element(group: number, tag: number, vr: string, value: string | number[]): number[] {
  const payload = typeof value === 'string' ? Array.from(encoder.encode(value)) : [...value];
  if (payload.length % 2) payload.push(vr === 'UI' || vr === 'OB' ? 0 : 0x20);
  const length = vr === 'OB' ? [0, 0, ...dword(payload.length)] : word(payload.length);
  return [...word(group), ...word(tag), ...encoder.encode(vr), ...length, ...payload];
}

function buildCalibrationImage(withPatient: boolean): Uint8Array {
  const meta = [
    ...element(2, 1, 'OB', [0, 1]),
    ...element(2, 2, 'UI', secondaryCapture),
    ...element(2, 3, 'UI', instance),
    ...element(2, 0x10, 'UI', explicitLittleEndian),
    ...element(2, 0x12, 'UI', '2.25.241857392650432115002'),
  ];
  const rows = 16;
  const columns = 24;
  const pixels: number[] = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      // Two concentric targets above a grayscale step wedge.
      const radius = Math.hypot(x - 11.5, y - 5.5);
      const target = radius < 2.5 ? 224 : radius < 5 ? 112 : 24;
      pixels.push(y < 12 ? target : Math.floor(x / 4) * 48);
    }
  }

  return Uint8Array.from([
    ...new Uint8Array(128), ...encoder.encode('DICM'),
    ...element(2, 0, 'UL', dword(meta.length)), ...meta,
    ...element(8, 0x16, 'UI', secondaryCapture),
    ...element(8, 0x18, 'UI', instance),
    ...element(8, 0x20, 'DA', ''),
    ...element(8, 0x30, 'TM', ''),
    ...element(8, 0x50, 'SH', ''),
    ...element(8, 0x60, 'CS', 'OT'),
    ...element(8, 0x64, 'CS', 'SYN'),
    ...element(8, 0x70, 'LO', 'ByteScope'),
    ...element(8, 0x90, 'PN', ''),
    ...element(0x10, 0x10, 'PN', withPatient ? 'Example^Robin' : ''),
    ...element(0x10, 0x20, 'LO', withPatient ? 'TEST-042' : ''),
    ...element(0x10, 0x30, 'DA', ''),
    ...element(0x10, 0x40, 'CS', ''),
    ...element(0x20, 0x0d, 'UI', '2.25.241857392650432115003'),
    ...element(0x20, 0x0e, 'UI', '2.25.241857392650432115004'),
    ...element(0x20, 0x10, 'SH', ''),
    ...element(0x20, 0x11, 'IS', '1'),
    ...element(0x20, 0x13, 'IS', '1'),
    ...element(0x20, 0x20, 'CS', ''),
    ...element(0x28, 0x02, 'US', word(1)),
    ...element(0x28, 0x04, 'CS', 'MONOCHROME2'),
    ...element(0x28, 0x10, 'US', word(rows)),
    ...element(0x28, 0x11, 'US', word(columns)),
    ...element(0x28, 0x100, 'US', word(8)),
    ...element(0x28, 0x101, 'US', word(8)),
    ...element(0x28, 0x102, 'US', word(7)),
    ...element(0x28, 0x103, 'US', word(0)),
    ...element(0x7fe0, 0x10, 'OB', pixels),
  ]);
}

export const dicomSamples: SampleFixture[] = [
  {
    id: 'calibration',
    name: 'Grayscale calibration target',
    fileName: 'calibration.dcm',
    description: 'A synthetic 24 × 16 secondary capture with a step wedge and empty patient fields.',
    build: () => buildCalibrationImage(false),
  },
  {
    id: 'interrupted-export',
    name: 'Interrupted image export',
    fileName: 'interrupted.dicom',
    description: 'Fictional patient identifiers accompany a pixel payload missing its last four rows.',
    build: () => buildCalibrationImage(true).subarray(0, -96),
  },
];
