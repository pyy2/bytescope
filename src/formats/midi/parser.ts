import type {
  BloatSlice,
  ByteRegion,
  ColorIndex,
  FormatDiagnostic,
  ParsedFile,
} from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

export interface MidiDivision {
  mode: 'ppq' | 'smpte';
  raw: number;
  ticksPerQuarter?: number;
  framesPerSecond?: number;
  ticksPerFrame?: number;
}

export interface MidiEvent {
  id: string;
  regionId: string;
  kind: string;
  label: string;
  startByte: number;
  endByte: number;
  delta: number;
  tick: number;
  channel?: number;
  pitch?: number;
  velocity?: number;
  noteAction?: 'on' | 'off';
  metaType?: number;
}

export interface MidiNote {
  id: string;
  trackIndex: number;
  channel: number;
  pitch: number;
  velocity: number;
  startTick: number;
  endTick: number;
  onStart: number;
  onEnd: number;
  offStart: number | null;
  offEnd: number | null;
  startRegionId: string;
  endRegionId: string | null;
  complete: boolean;
}

export interface MidiTrack {
  index: number;
  name: string;
  start: number;
  end: number;
  regionId: string;
  endTick: number;
  events: MidiEvent[];
  notes: MidiNote[];
}

export interface MidiTempo {
  trackIndex: number;
  tick: number;
  microsecondsPerQuarter: number;
  byteStart: number;
  byteEnd: number;
}

export interface MidiTimeSignature {
  trackIndex: number;
  tick: number;
  numerator: number;
  denominator: number;
  byteStart: number;
  byteEnd: number;
}

export interface MidiParsedData {
  formatType: number | null;
  declaredTrackCount: number | null;
  division: MidiDivision | null;
  tracks: MidiTrack[];
  notes: MidiNote[];
  tempos: MidiTempo[];
  timeSignatures: MidiTimeSignature[];
}

interface VariableLengthValue {
  value: number;
  next: number;
  byteLength: number;
  complete: boolean;
}

interface ParsedTrackBody {
  events: MidiEvent[];
  notes: MidiNote[];
  eventRegions: ByteRegion[];
  endTick: number;
  trackName: string;
  tempos: MidiTempo[];
  timeSignatures: MidiTimeSignature[];
  trailerRegion: ByteRegion | null;
}

const MIDI_COLORS: ColorIndex[] = [2, 3, 4, 5, 6, 7, 8, 1];

function readU32BE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] * 0x1000000 +
    bytes[offset + 1] * 0x10000 +
    bytes[offset + 2] * 0x100 +
    bytes[offset + 3]
  );
}

function readU16BE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] * 0x100 + bytes[offset + 1];
}

function readVariableLength(bytes: Uint8Array, offset: number, limit: number): VariableLengthValue {
  let value = 0;
  let cursor = offset;
  let count = 0;

  while (cursor < limit && count < 4) {
    const byte = bytes[cursor];
    cursor++;
    count++;
    value = value * 128 + (byte & 0x7f);

    if ((byte & 0x80) === 0) {
      return { value, next: cursor, byteLength: count, complete: true };
    }
  }

  return { value, next: cursor, byteLength: count, complete: false };
}

function textFromBytes(bytes: Uint8Array, start: number, endExclusive: number): string {
  let result = '';
  for (let offset = start; offset < endExclusive; offset++) {
    const byte = bytes[offset];
    result += byte >= 32 && byte <= 126 ? String.fromCharCode(byte) : '�';
  }
  return result;
}

function boundedRange(bytes: Uint8Array, start: number, end: number): [number, number] | undefined {
  if (bytes.length === 0) return undefined;
  const safeStart = Math.max(0, Math.min(bytes.length - 1, start));
  const safeEnd = Math.max(safeStart, Math.min(bytes.length - 1, end));
  return [safeStart, safeEnd];
}

function addDiagnostic(
  bytes: Uint8Array,
  diagnostics: FormatDiagnostic[],
  severity: FormatDiagnostic['severity'],
  code: string,
  message: string,
  start?: number,
  end?: number,
): void {
  const diagnostic: FormatDiagnostic = { severity, code, message };
  if (start !== undefined && end !== undefined) {
    const range = boundedRange(bytes, start, end);
    if (range) {
      diagnostic.start = range[0];
      diagnostic.end = range[1];
    }
  }
  diagnostics.push(diagnostic);
}

function eventColor(trackIndex: number): ColorIndex {
  return MIDI_COLORS[trackIndex % MIDI_COLORS.length];
}

function makeEventRegion(event: MidiEvent, trackIndex: number): ByteRegion {
  return {
    id: event.regionId,
    name: event.label,
    start: event.startByte,
    end: event.endByte,
    colorIndex: eventColor(trackIndex),
    category: event.kind === 'meta' ? 'metadata' : 'code',
    summary: `${event.label} at tick ${event.tick}, delta ${event.delta} ticks (${hexOffset(event.startByte, 4)}).`,
    fields: [
      { key: 'Delta time', value: `${event.delta} ticks`, offset: event.startByte },
      { key: 'Event', value: event.label, offset: event.startByte, length: event.endByte - event.startByte + 1 },
    ],
  };
}

function parseTrackBody(
  bytes: Uint8Array,
  start: number,
  limit: number,
  trackIndex: number,
  diagnostics: FormatDiagnostic[],
): ParsedTrackBody {
  const events: MidiEvent[] = [];
  const notes: MidiNote[] = [];
  const eventRegions: ByteRegion[] = [];
  const tempos: MidiTempo[] = [];
  const timeSignatures: MidiTimeSignature[] = [];
  const pendingNotes = new Map<string, MidiEvent[]>();
  let cursor = start;
  let tick = 0;
  let runningStatus: number | null = null;
  let trackName = `Track ${trackIndex + 1}`;
  let trailerRegion: ByteRegion | null = null;

  while (cursor < limit) {
    const eventStart = cursor;
    const deltaValue = readVariableLength(bytes, cursor, limit);
    if (!deltaValue.complete) {
      addDiagnostic(
        bytes,
        diagnostics,
        'error',
        'TRUNCATED_DELTA_TIME',
        'Track ends inside a delta-time variable-length value or the value exceeds four bytes.',
        eventStart,
        Math.max(eventStart, deltaValue.next - 1),
      );
      trailerRegion = {
        id: `track-${trackIndex}-truncated-delta`,
        name: 'Incomplete delta time',
        start: eventStart,
        end: limit - 1,
        colorIndex: 8,
        category: 'trailer',
        summary: 'Unterminated or overlong variable-length delta-time value.',
      };
      cursor = limit;
      break;
    }

    cursor = deltaValue.next;
    tick = Math.min(Number.MAX_SAFE_INTEGER, tick + deltaValue.value);

    let status: number;
    if (cursor < limit && bytes[cursor] >= 0x80) {
      status = bytes[cursor++];
    } else if (runningStatus !== null) {
      status = runningStatus;
    } else {
      addDiagnostic(
        bytes,
        diagnostics,
        'error',
        'MISSING_EVENT_STATUS',
        'A data byte appears without a prior channel running status.',
        eventStart,
        Math.max(eventStart, cursor - 1),
      );
      trailerRegion = {
        id: `track-${trackIndex}-missing-status`,
        name: 'Data without status',
        start: eventStart,
        end: limit - 1,
        colorIndex: 8,
        category: 'trailer',
        summary: 'Track event could not be decoded because no status byte is available.',
      };
      cursor = limit;
      break;
    }

    if (status >= 0x80 && status <= 0xef) {
      runningStatus = status;
      const high = status & 0xf0;
      const channel = status & 0x0f;
      const dataLength = high === 0xc0 || high === 0xd0 ? 1 : 2;
      if (cursor + dataLength > limit) {
        addDiagnostic(
          bytes,
          diagnostics,
          'error',
          'TRUNCATED_CHANNEL_EVENT',
          `Channel event 0x${status.toString(16).toUpperCase()} is missing data bytes.`,
          eventStart,
          limit - 1,
        );
        trailerRegion = {
          id: `track-${trackIndex}-truncated-event`,
          name: 'Incomplete channel event',
          start: eventStart,
          end: limit - 1,
          colorIndex: 8,
          category: 'trailer',
          summary: 'Channel event ended before all data bytes were present.',
        };
        cursor = limit;
        break;
      }

      const firstData = bytes[cursor++];
      const secondData = dataLength === 2 ? bytes[cursor++] : undefined;
      if (firstData >= 0x80 || (secondData !== undefined && secondData >= 0x80)) {
        addDiagnostic(
          bytes,
          diagnostics,
          'warning',
          'STATUS_BYTE_IN_EVENT_DATA',
          'A channel event data byte has its high bit set.',
          cursor - dataLength,
          cursor - 1,
        );
      }

      const isNoteOn = high === 0x90 && (secondData ?? 0) > 0;
      const isNoteOff = high === 0x80 || (high === 0x90 && secondData === 0);
      const pitch = firstData & 0x7f;
      const velocity = (secondData ?? 0) & 0x7f;
      const kind = isNoteOn ? 'note-on' : isNoteOff ? 'note-off' : 'channel';
      const label = isNoteOn
        ? `Note on · ${pitch} · ch ${channel + 1}`
        : isNoteOff
          ? `Note off · ${pitch} · ch ${channel + 1}`
          : `MIDI 0x${high.toString(16).toUpperCase()} · ch ${channel + 1}`;
      const event: MidiEvent = {
        id: `track-${trackIndex}-event-${events.length}`,
        regionId: `track-${trackIndex}-event-${events.length}`,
        kind,
        label,
        startByte: eventStart,
        endByte: cursor - 1,
        delta: deltaValue.value,
        tick,
        channel,
        pitch,
        velocity,
        noteAction: isNoteOn ? 'on' : isNoteOff ? 'off' : undefined,
      };
      events.push(event);
      eventRegions.push(makeEventRegion(event, trackIndex));

      if (isNoteOn) {
        const key = `${channel}:${pitch}`;
        const pending = pendingNotes.get(key) ?? [];
        pending.push(event);
        pendingNotes.set(key, pending);
      } else if (isNoteOff) {
        const key = `${channel}:${pitch}`;
        const pending = pendingNotes.get(key);
        const noteOn = pending?.shift();
        if (!noteOn) {
          addDiagnostic(
            bytes,
            diagnostics,
            'warning',
            'UNMATCHED_NOTE_OFF',
            `Note-off for pitch ${pitch} on channel ${channel + 1} has no matching note-on.`,
            event.startByte,
            event.endByte,
          );
        } else {
          notes.push({
            id: `${noteOn.id}-note`,
            trackIndex,
            channel,
            pitch,
            velocity: noteOn.velocity ?? 0,
            startTick: noteOn.tick,
            endTick: tick,
            onStart: noteOn.startByte,
            onEnd: noteOn.endByte,
            offStart: event.startByte,
            offEnd: event.endByte,
            startRegionId: noteOn.regionId,
            endRegionId: event.regionId,
            complete: true,
          });
        }
      }

      continue;
    }

    if (status === 0xff) {
      runningStatus = null;
      if (cursor >= limit) {
        addDiagnostic(bytes, diagnostics, 'error', 'TRUNCATED_META_EVENT', 'Meta event is missing its type byte.', eventStart, limit - 1);
        cursor = limit;
        break;
      }
      const metaType = bytes[cursor++];
      const lengthValue = readVariableLength(bytes, cursor, limit);
      if (!lengthValue.complete) {
        addDiagnostic(
          bytes,
          diagnostics,
          'error',
          'TRUNCATED_META_LENGTH',
          'Meta event has an incomplete or overlong payload length.',
          eventStart,
          Math.max(eventStart, lengthValue.next - 1),
        );
        trailerRegion = {
          id: `track-${trackIndex}-truncated-meta`,
          name: 'Incomplete meta event',
          start: eventStart,
          end: limit - 1,
          colorIndex: 8,
          category: 'trailer',
          summary: 'Meta event payload length could not be decoded.',
        };
        cursor = limit;
        break;
      }
      cursor = lengthValue.next;
      const payloadStart = cursor;
      const payloadEnd = Math.min(limit, payloadStart + lengthValue.value);
      if (payloadEnd < payloadStart + lengthValue.value) {
        addDiagnostic(
          bytes,
          diagnostics,
          'error',
          'TRUNCATED_META_PAYLOAD',
          `Meta event declares ${lengthValue.value} payload bytes but only ${limit - payloadStart} remain.`,
          eventStart,
          limit - 1,
        );
      }
      cursor = payloadEnd;
      const eventEnd = Math.max(eventStart, cursor - 1);
      let label = `Meta 0x${metaType.toString(16).toUpperCase().padStart(2, '0')}`;
      if (metaType === 0x03) {
        const name = textFromBytes(bytes, payloadStart, payloadEnd);
        if (name) trackName = name;
        label = name ? `Track name · ${name}` : 'Track name';
      } else if (metaType === 0x2f) {
        label = 'End of track';
      } else if (metaType === 0x51 && payloadEnd - payloadStart >= 3) {
        const tempo = bytes[payloadStart] * 0x10000 + bytes[payloadStart + 1] * 0x100 + bytes[payloadStart + 2];
        if (tempo === 0) {
          addDiagnostic(
            bytes,
            diagnostics,
            'warning',
            'ZERO_TEMPO',
            'Tempo meta event encodes zero microseconds per quarter note.',
            eventStart,
            eventEnd,
          );
        }
        tempos.push({
          trackIndex,
          tick,
          microsecondsPerQuarter: tempo,
          byteStart: eventStart,
          byteEnd: eventEnd,
        });
        label = tempo > 0 ? `Tempo · ${Math.round(60_000_000 / tempo)} BPM` : 'Tempo · invalid zero value';
      } else if (metaType === 0x58 && payloadEnd - payloadStart >= 2) {
        const denominatorPower = bytes[payloadStart + 1];
        const denominator = denominatorPower < 16 ? 2 ** denominatorPower : 0;
        timeSignatures.push({
          trackIndex,
          tick,
          numerator: bytes[payloadStart],
          denominator,
          byteStart: eventStart,
          byteEnd: eventEnd,
        });
        label = `Time signature · ${bytes[payloadStart]}/${denominator || `2^${denominatorPower}`}`;
      }

      const event: MidiEvent = {
        id: `track-${trackIndex}-event-${events.length}`,
        regionId: `track-${trackIndex}-event-${events.length}`,
        kind: 'meta',
        label,
        startByte: eventStart,
        endByte: eventEnd,
        delta: deltaValue.value,
        tick,
        metaType,
      };
      events.push(event);
      eventRegions.push(makeEventRegion(event, trackIndex));

      if (metaType === 0x2f) {
        if (cursor < limit) {
          addDiagnostic(
            bytes,
            diagnostics,
            'warning',
            'DATA_AFTER_END_OF_TRACK',
            `${limit - cursor} byte(s) follow the end-of-track event.`,
            cursor,
            limit - 1,
          );
          trailerRegion = {
            id: `track-${trackIndex}-after-eot`,
            name: 'Bytes after end of track',
            start: cursor,
            end: limit - 1,
            colorIndex: 8,
            category: 'trailer',
            summary: 'Unexpected bytes follow the end-of-track meta event.',
          };
        }
        cursor = limit;
        break;
      }
      continue;
    }

    if (status === 0xf0 || status === 0xf7) {
      runningStatus = null;
      const lengthValue = readVariableLength(bytes, cursor, limit);
      if (!lengthValue.complete) {
        addDiagnostic(
          bytes,
          diagnostics,
          'error',
          'TRUNCATED_SYSEX_LENGTH',
          'System-exclusive event has an incomplete payload length.',
          eventStart,
          Math.max(eventStart, lengthValue.next - 1),
        );
        cursor = limit;
        break;
      }
      cursor = lengthValue.next;
      const payloadStart = cursor;
      const payloadEnd = Math.min(limit, payloadStart + lengthValue.value);
      if (payloadEnd < payloadStart + lengthValue.value) {
        addDiagnostic(
          bytes,
          diagnostics,
          'error',
          'TRUNCATED_SYSEX_PAYLOAD',
          `System-exclusive event declares ${lengthValue.value} bytes but only ${limit - payloadStart} remain.`,
          eventStart,
          limit - 1,
        );
      }
      cursor = payloadEnd;
      const event: MidiEvent = {
        id: `track-${trackIndex}-event-${events.length}`,
        regionId: `track-${trackIndex}-event-${events.length}`,
        kind: 'sysex',
        label: status === 0xf0 ? 'System exclusive' : 'System exclusive continuation',
        startByte: eventStart,
        endByte: Math.max(eventStart, cursor - 1),
        delta: deltaValue.value,
        tick,
      };
      events.push(event);
      eventRegions.push(makeEventRegion(event, trackIndex));
      continue;
    }

    const systemDataLengths: Record<number, number> = {
      0xf1: 1,
      0xf2: 2,
      0xf3: 1,
      0xf6: 0,
      0xf8: 0,
      0xf9: 0,
      0xfa: 0,
      0xfb: 0,
      0xfc: 0,
      0xfd: 0,
      0xfe: 0,
    };
    const systemLength = systemDataLengths[status];
    if (systemLength === undefined) {
      runningStatus = null;
      addDiagnostic(
        bytes,
        diagnostics,
        'warning',
        'UNKNOWN_SYSTEM_EVENT',
        `Unrecognized system status 0x${status.toString(16).toUpperCase()}.`,
        eventStart,
        cursor - 1,
      );
      continue;
    }
    runningStatus = null;
    if (cursor + systemLength > limit) {
      addDiagnostic(bytes, diagnostics, 'error', 'TRUNCATED_SYSTEM_EVENT', 'System event is missing data bytes.', eventStart, limit - 1);
      cursor = limit;
      break;
    }
    cursor += systemLength;
    const event: MidiEvent = {
      id: `track-${trackIndex}-event-${events.length}`,
      regionId: `track-${trackIndex}-event-${events.length}`,
      kind: 'system',
      label: `System event 0x${status.toString(16).toUpperCase()}`,
      startByte: eventStart,
      endByte: cursor - 1,
      delta: deltaValue.value,
      tick,
    };
    events.push(event);
    eventRegions.push(makeEventRegion(event, trackIndex));

  }

  for (const pending of pendingNotes.values()) {
    for (const noteOn of pending) {
      notes.push({
        id: `${noteOn.id}-open-note`,
        trackIndex,
        channel: noteOn.channel ?? 0,
        pitch: noteOn.pitch ?? 0,
        velocity: noteOn.velocity ?? 0,
        startTick: noteOn.tick,
        endTick: tick,
        onStart: noteOn.startByte,
        onEnd: noteOn.endByte,
        offStart: null,
        offEnd: null,
        startRegionId: noteOn.regionId,
        endRegionId: null,
        complete: false,
      });
      addDiagnostic(
        bytes,
        diagnostics,
        'warning',
        'UNMATCHED_NOTE_ON',
        `Note-on for pitch ${noteOn.pitch} on channel ${(noteOn.channel ?? 0) + 1} has no matching note-off.`,
        noteOn.startByte,
        noteOn.endByte,
      );
    }
  }

  return {
    events,
    notes,
    eventRegions,
    endTick: tick,
    trackName,
    tempos,
    timeSignatures,
    trailerRegion,
  };
}

export function detectMidi(bytes: Uint8Array, fileName?: string): boolean {
  const hasMagic =
    bytes.length >= 4 &&
    bytes[0] === 0x4d &&
    bytes[1] === 0x54 &&
    bytes[2] === 0x68 &&
    bytes[3] === 0x64;
  return hasMagic || Boolean(fileName && /\.(mid|midi)$/i.test(fileName));
}

export function parseMidi(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const data: MidiParsedData = {
    formatType: null,
    declaredTrackCount: null,
    division: null,
    tracks: [],
    notes: [],
    tempos: [],
    timeSignatures: [],
  };

  if (bytes.length < 8) {
    addDiagnostic(
      bytes,
      diagnostics,
      'error',
      'TRUNCATED_MIDI_HEADER',
      `MIDI header requires at least 8 bytes before its chunk length can be read; found ${bytes.length}.`,
      0,
      bytes.length - 1,
    );
    return {
      formatId: 'midi',
      formatName: 'MIDI Sequence',
      summary: 'Truncated Standard MIDI File header.',
      regions,
      diagnostics,
      bloat,
      data,
    };
  }

  const hasMagic = bytes[0] === 0x4d && bytes[1] === 0x54 && bytes[2] === 0x68 && bytes[3] === 0x64;
  if (!hasMagic) {
    addDiagnostic(bytes, diagnostics, 'error', 'INVALID_MIDI_MAGIC', 'Expected the MThd Standard MIDI File signature.', 0, 3);
  }

  const headerLength = readU32BE(bytes, 4);
  const headerEnd = Math.min(bytes.length - 1, Math.max(7, 8 + headerLength - 1));
  const headerFields: ByteRegion['fields'] = [
    { key: 'Magic', value: textFromBytes(bytes, 0, 4), offset: 0, length: 4 },
    { key: 'Header length', value: `${headerLength} bytes`, offset: 4, length: 4 },
  ];

  if (headerLength < 6) {
    addDiagnostic(
      bytes,
      diagnostics,
      'error',
      'SHORT_MIDI_HEADER',
      `MThd declares ${headerLength} bytes; the standard format, track count, and division fields require 6.`,
      4,
      7,
    );
  }
  if (8 + headerLength > bytes.length) {
    addDiagnostic(
      bytes,
      diagnostics,
      'error',
      'TRUNCATED_MIDI_HEADER',
      `MThd declares ${headerLength} header bytes but only ${Math.max(0, bytes.length - 8)} are available.`,
      4,
      bytes.length - 1,
    );
  }

  if (headerLength >= 2 && bytes.length >= 10) {
    data.formatType = readU16BE(bytes, 8);
    headerFields.push({ key: 'Format', value: `${data.formatType}${data.formatType === 0 ? ' · single-track' : data.formatType === 1 ? ' · synchronous tracks' : data.formatType === 2 ? ' · independent patterns' : ' · reserved'}`, offset: 8, length: 2 });
    if (data.formatType > 2) {
      addDiagnostic(bytes, diagnostics, 'warning', 'UNKNOWN_MIDI_FORMAT', `Format type ${data.formatType} is reserved.`, 8, 9);
    }
  }
  if (headerLength >= 4 && bytes.length >= 12) {
    data.declaredTrackCount = readU16BE(bytes, 10);
    headerFields.push({ key: 'Track count', value: String(data.declaredTrackCount), offset: 10, length: 2 });
  }
  if (headerLength >= 6 && bytes.length >= 14) {
    const rawDivision = readU16BE(bytes, 12);
    if ((rawDivision & 0x8000) === 0) {
      data.division = { mode: 'ppq', raw: rawDivision, ticksPerQuarter: rawDivision };
      headerFields.push({ key: 'Time division', value: `${rawDivision} ticks per quarter note`, offset: 12, length: 2 });
      if (rawDivision === 0) {
        addDiagnostic(bytes, diagnostics, 'error', 'ZERO_TICKS_PER_QUARTER', 'PPQ time division cannot be zero.', 12, 13);
      }
    } else {
      const signedFrames = (rawDivision >> 8) - 256;
      const frameCode = -signedFrames;
      const ticksPerFrame = rawDivision & 0xff;
      data.division = {
        mode: 'smpte',
        raw: rawDivision,
        framesPerSecond: frameCode === 29 ? 29.97 : frameCode,
        ticksPerFrame,
      };
      headerFields.push({
        key: 'Time division',
        value: `${frameCode === 29 ? '29.97' : frameCode} fps · ${ticksPerFrame} ticks per frame`,
        offset: 12,
        length: 2,
      });
      if (ticksPerFrame === 0) {
        addDiagnostic(bytes, diagnostics, 'error', 'ZERO_TICKS_PER_FRAME', 'SMPTE time division cannot have zero ticks per frame.', 12, 13);
      }
    }
  }

  regions.push({
    id: 'midi-header',
    name: 'MThd Header',
    start: 0,
    end: headerEnd,
    colorIndex: 1,
    category: 'header',
    summary: `Standard MIDI header · ${data.formatType === null ? 'format unknown' : `format ${data.formatType}`} · ${data.declaredTrackCount === null ? 'track count unknown' : `${data.declaredTrackCount} track(s)`}.`,
    fields: headerFields,
  });

  let cursor = Math.min(bytes.length, 8 + headerLength);
  let actualTrackCount = 0;
  while (cursor < bytes.length) {
    const chunkStart = cursor;
    const remaining = bytes.length - cursor;
    if (remaining < 8) {
      addDiagnostic(
        bytes,
        diagnostics,
        'warning',
        'TRAILING_CHUNK_FRAGMENT',
        `Only ${remaining} byte(s) remain; a MIDI chunk header requires 8.`,
        chunkStart,
        bytes.length - 1,
      );
      regions.push({
        id: `midi-trailer-${chunkStart}`,
        name: 'Trailing fragment',
        start: chunkStart,
        end: bytes.length - 1,
        colorIndex: 8,
        category: 'trailer',
        summary: 'Bytes at end of file do not form a complete chunk header.',
      });
      break;
    }

    const chunkName = textFromBytes(bytes, cursor, cursor + 4);
    const chunkLength = readU32BE(bytes, cursor + 4);
    const bodyStart = cursor + 8;
    const declaredEndExclusive = bodyStart + chunkLength;
    const bodyEndExclusive = Math.min(bytes.length, declaredEndExclusive);
    const chunkEnd = Math.max(chunkStart + 7, bodyEndExclusive - 1);
    const isTrack = chunkName === 'MTrk';
    let name = isTrack ? `Track ${actualTrackCount + 1}` : `${chunkName} Chunk`;
    let colorIndex: ColorIndex = isTrack ? eventColor(actualTrackCount) : 8;
    let category: ByteRegion['category'] = isTrack ? 'code' : 'payload';
    let children: ByteRegion[] = [];
    const fields: NonNullable<ByteRegion['fields']> = [
      { key: 'Chunk type', value: chunkName, offset: chunkStart, length: 4 },
      { key: 'Declared length', value: `${chunkLength} bytes`, offset: chunkStart + 4, length: 4 },
    ];

    if (declaredEndExclusive > bytes.length) {
      addDiagnostic(
        bytes,
        diagnostics,
        'error',
        isTrack ? 'TRUNCATED_TRACK_CHUNK' : 'TRUNCATED_MIDI_CHUNK',
        `${chunkName} declares ${chunkLength} payload bytes but only ${bytes.length - bodyStart} remain.`,
        chunkStart,
        bytes.length - 1,
      );
    }

    if (isTrack) {
      const trackIndex = actualTrackCount;
      actualTrackCount++;
      const parsedTrack = parseTrackBody(bytes, bodyStart, bodyEndExclusive, trackIndex, diagnostics);
      name = parsedTrack.trackName;
      children = parsedTrack.eventRegions;
      if (parsedTrack.trailerRegion) children.push(parsedTrack.trailerRegion);
      fields.push({ key: 'Decoded events', value: String(parsedTrack.events.length) });
      fields.push({ key: 'Decoded notes', value: String(parsedTrack.notes.length) });
      const trackRegionId = `midi-track-${trackIndex}`;
      fields.push({ key: 'Track index', value: String(trackIndex + 1), offset: chunkStart });
      regions.push({
        id: trackRegionId,
        name,
        start: chunkStart,
        end: chunkEnd,
        colorIndex,
        category,
        summary: `${parsedTrack.events.length} event(s), ${parsedTrack.notes.length} note(s), ending at tick ${parsedTrack.endTick}.`,
        fields,
        children,
      });
      const track: MidiTrack = {
        index: trackIndex,
        name,
        start: chunkStart,
        end: chunkEnd,
        regionId: trackRegionId,
        endTick: parsedTrack.endTick,
        events: parsedTrack.events,
        notes: parsedTrack.notes,
      };
      data.tracks.push(track);
      data.notes.push(...parsedTrack.notes);
      data.tempos.push(...parsedTrack.tempos);
      data.timeSignatures.push(...parsedTrack.timeSignatures);
    } else {
      addDiagnostic(
        bytes,
        diagnostics,
        'info',
        'UNKNOWN_CHUNK',
        `Preserved non-track ${chunkName} chunk (${chunkLength} payload bytes).`,
        chunkStart,
        chunkEnd,
      );
      regions.push({
        id: `midi-chunk-${chunkStart}`,
        name,
        start: chunkStart,
        end: chunkEnd,
        colorIndex,
        category,
        summary: `${chunkName} chunk with ${chunkLength} payload bytes.`,
        fields,
      });
    }

    cursor = bodyEndExclusive;
    if (chunkLength === 0) cursor = bodyStart;
    if (cursor <= chunkStart) break;
  }

  if (data.declaredTrackCount !== null && data.declaredTrackCount !== actualTrackCount) {
    addDiagnostic(
      bytes,
      diagnostics,
      'warning',
      'TRACK_COUNT_MISMATCH',
      `Header declares ${data.declaredTrackCount} track(s), but ${actualTrackCount} MTrk chunk(s) were found.`,
      10,
      11,
    );
  }

  for (const region of regions) {
    bloat.push({
      label: region.name,
      bytes: region.end - region.start + 1,
      colorIndex: region.colorIndex,
      regionId: region.id,
    });
  }

  const typeName = data.formatType === 0 ? 'single-track' : data.formatType === 1 ? 'synchronous' : data.formatType === 2 ? 'pattern' : 'unknown-format';
  return {
    formatId: 'midi',
    formatName: 'Standard MIDI File',
    summary: `${typeName} MIDI sequence · ${data.tracks.length} track(s), ${data.notes.length} decoded note(s), ${diagnostics.length} diagnostic(s).`,
    regions,
    diagnostics,
    bloat,
    data,
  };
}
