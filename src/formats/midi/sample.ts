import type { SampleFixture } from '../../core/types';

function u32be(value: number): number[] {
  return [
    (value >>> 24) & 0xff,
    (value >>> 16) & 0xff,
    (value >>> 8) & 0xff,
    value & 0xff,
  ];
}

function u16be(value: number): number[] {
  return [(value >>> 8) & 0xff, value & 0xff];
}

function chunk(id: string, payload: number[]): number[] {
  const name = Array.from(id, (character) => character.charCodeAt(0));
  return [...name, ...u32be(payload.length), ...payload];
}

function midiFile(formatType: number, trackCount: number, division: number, tracks: number[][]): Uint8Array {
  const header = [...Array.from('MThd', (character) => character.charCodeAt(0)), 0, 0, 0, 6];
  const headerFields = [...u16be(formatType), ...u16be(trackCount), ...u16be(division)];
  return new Uint8Array([...header, ...headerFields, ...tracks.flat()]);
}

/** Canonical two-note, one-track Standard MIDI File at 480 PPQ. */
export function buildCanonicalMidiSample(): Uint8Array {
  const track = [
    0x00, 0xff, 0x03, 0x05, 0x50, 0x69, 0x61, 0x6e, 0x6f, // Track name: Piano
    0x00, 0x90, 0x3c, 0x60, // C4 on at tick 0
    0x60, 0x80, 0x3c, 0x40, // C4 off at tick 96
    0x00, 0x90, 0x40, 0x58, // E4 on at tick 96
    0x60, 0x80, 0x40, 0x40, // E4 off at tick 192
    0x00, 0xff, 0x2f, 0x00, // End of track
  ];
  return midiFile(0, 1, 480, [chunk('MTrk', track)]);
}

/** Forensic specimen: declares two tracks and a ten-byte track body, but ends in an open VLQ. */
export function buildForensicMidiSample(): Uint8Array {
  const header = [
    ...Array.from('MThd', (character) => character.charCodeAt(0)),
    0, 0, 0, 6,
    ...u16be(1),
    ...u16be(2),
    ...u16be(480),
  ];
  const truncatedTrack = [
    ...Array.from('MTrk', (character) => character.charCodeAt(0)),
    ...u32be(10),
    0x00, 0x90, 0x3c, 0x64, // Note on with no corresponding note off
    0x80, // Truncated delta-time VLQ
  ];
  return new Uint8Array([...header, ...truncatedTrack]);
}

export const midiSamples: SampleFixture[] = [
  {
    id: 'piano-interval',
    name: 'Piano interval · 480 PPQ',
    fileName: 'piano-interval.mid',
    description: 'A clean type-0 sequence with a named piano track and two adjacent quarter-beat notes.',
    build: buildCanonicalMidiSample,
  },
  {
    id: 'truncated-track',
    name: 'Truncated track forensic sample',
    fileName: 'truncated-sequence.midi',
    description: 'A type-1 header declares two tracks while the only track is truncated inside a delta-time VLQ.',
    build: buildForensicMidiSample,
  },
];
