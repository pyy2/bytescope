import type {
  BloatSlice,
  ByteRegion,
  ColorIndex,
  FormatDiagnostic,
  ParsedFile,
} from '../../core/types';
import { hexOffset } from '../../core/rangeIndex';

const APIC_BLOAT_THRESHOLD = 16 * 1024;
const TEXT_FRAME_NAMES: Record<string, string> = {
  TIT2: 'Title',
  TPE1: 'Lead artist',
};

export interface Id3Frame {
  id: string;
  name: string;
  start: number;
  end: number;
  payloadStart: number;
  payloadSize: number;
  text?: string;
  mimeType?: string;
  pictureType?: number;
  description?: string;
  imageBytes?: number;
}

export interface MpegFrame {
  start: number;
  end: number;
  size: number;
  version: string;
  layer: string;
  bitrateKbps: number;
  sampleRate: number;
  channelMode: string;
  durationSeconds: number;
  timelineStartSeconds: number;
  complete: boolean;
}

export interface Mp3Data {
  id3Version?: string;
  title?: string;
  artist?: string;
  id3Frames: Id3Frame[];
  mpegFrames: MpegFrame[];
  durationSeconds: number;
  averageBitrateKbps: number;
}

interface MpegHeader {
  version: string;
  layer: string;
  bitrateKbps: number;
  sampleRate: number;
  channelMode: string;
  frameSize: number;
  samplesPerFrame: number;
}

const MPEG1_BITRATES: Record<string, number[]> = {
  I: [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  II: [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  III: [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
};

const MPEG2_BITRATES: Record<string, number[]> = {
  I: [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  II: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  III: [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};

function readSynchsafe(bytes: Uint8Array, offset: number): number | null {
  if (offset + 4 > bytes.length) return null;
  const a = bytes[offset];
  const b = bytes[offset + 1];
  const c = bytes[offset + 2];
  const d = bytes[offset + 3];
  if ((a | b | c | d) & 0x80) return null;
  return (a << 21) | (b << 14) | (c << 7) | d;
}

function readUint32BE(bytes: Uint8Array, offset: number): number {
  return (
    bytes[offset] * 0x1000000 +
    (bytes[offset + 1] << 16) +
    (bytes[offset + 2] << 8) +
    bytes[offset + 3]
  );
}

function decodeText(bytes: Uint8Array, encoding: number): string {
  const labels: Record<number, string> = {
    0: 'windows-1252',
    1: 'utf-16',
    2: 'utf-16be',
    3: 'utf-8',
  };
  const label = labels[encoding] ?? 'utf-8';
  try {
    return new TextDecoder(label).decode(bytes).replace(/\0+$/g, '').trim();
  } catch {
    return new TextDecoder().decode(bytes).replace(/\0+$/g, '').trim();
  }
}

function readTerminatedString(
  bytes: Uint8Array,
  start: number,
  end: number,
  encoding: number,
): { value: string; next: number } {
  const wide = encoding === 1 || encoding === 2;
  let cursor = start;
  while (cursor < end) {
    if (bytes[cursor] === 0 && (!wide || cursor + 1 >= end || bytes[cursor + 1] === 0)) {
      const value = decodeText(bytes.subarray(start, cursor), encoding);
      return { value, next: Math.min(end, cursor + (wide ? 2 : 1)) };
    }
    cursor += wide ? 2 : 1;
  }
  return { value: decodeText(bytes.subarray(start, end), encoding), next: end };
}

function parseApic(
  bytes: Uint8Array,
  payloadStart: number,
  payloadEnd: number,
): Pick<Id3Frame, 'mimeType' | 'pictureType' | 'description' | 'imageBytes'> {
  if (payloadStart >= payloadEnd) return { imageBytes: 0 };
  const encoding = bytes[payloadStart];
  const mimeField = readTerminatedString(bytes, payloadStart + 1, payloadEnd, 0);
  const pictureTypeOffset = mimeField.next;
  if (pictureTypeOffset >= payloadEnd) {
    return { mimeType: mimeField.value, imageBytes: 0 };
  }

  const pictureType = bytes[pictureTypeOffset];
  const descriptionField = readTerminatedString(bytes, pictureTypeOffset + 1, payloadEnd, encoding);
  return {
    mimeType: mimeField.value,
    pictureType,
    description: descriptionField.value,
    imageBytes: Math.max(0, payloadEnd - descriptionField.next),
  };
}

function isMpegSync(bytes: Uint8Array, offset: number): boolean {
  return offset + 1 < bytes.length && bytes[offset] === 0xff && (bytes[offset + 1] & 0xe0) === 0xe0;
}

function parseMpegHeader(bytes: Uint8Array, offset: number): MpegHeader | null {
  if (offset + 4 > bytes.length || !isMpegSync(bytes, offset)) return null;

  const second = bytes[offset + 1];
  const third = bytes[offset + 2];
  const fourth = bytes[offset + 3];
  const versionBits = (second >> 3) & 0x03;
  const layerBits = (second >> 1) & 0x03;
  const bitrateIndex = (third >> 4) & 0x0f;
  const sampleRateIndex = (third >> 2) & 0x03;
  const padding = (third >> 1) & 0x01;

  if (versionBits === 1 || layerBits === 0 || bitrateIndex === 0 || bitrateIndex === 15 || sampleRateIndex === 3) {
    return null;
  }

  const version = versionBits === 3 ? 'MPEG 1' : versionBits === 2 ? 'MPEG 2' : 'MPEG 2.5';
  const layer = layerBits === 3 ? 'I' : layerBits === 2 ? 'II' : 'III';
  const baseSampleRates = [44100, 48000, 32000];
  const divisor = versionBits === 3 ? 1 : versionBits === 2 ? 2 : 4;
  const sampleRate = baseSampleRates[sampleRateIndex] / divisor;
  const bitrateTable = versionBits === 3 ? MPEG1_BITRATES[layer] : MPEG2_BITRATES[layer];
  const bitrateKbps = bitrateTable[bitrateIndex] ?? 0;
  const samplesPerFrame = layer === 'I' ? 384 : layer === 'III' && versionBits !== 3 ? 576 : 1152;
  const coefficient = layer === 'I' ? 12 : layer === 'III' && versionBits !== 3 ? 72 : 144;
  const frameSize = Math.floor((coefficient * bitrateKbps * 1000) / sampleRate + padding) * (layer === 'I' ? 4 : 1);
  const channelModeBits = (fourth >> 6) & 0x03;
  const channelModes = ['Stereo', 'Joint stereo', 'Dual channel', 'Mono'];

  return {
    version,
    layer,
    bitrateKbps,
    sampleRate,
    channelMode: channelModes[channelModeBits],
    frameSize,
    samplesPerFrame,
  };
}

function findNextMpegFrame(bytes: Uint8Array, from: number): number {
  for (let offset = from; offset + 3 < bytes.length; offset++) {
    if (parseMpegHeader(bytes, offset)) return offset;
  }
  return -1;
}

function addRegion(
  regions: ByteRegion[],
  region: ByteRegion,
): void {
  if (region.start >= 0 && region.end >= region.start) regions.push(region);
}

export function detectMp3(bytes: Uint8Array, fileName?: string): boolean {
  const hasId3 = bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33;
  return hasId3 || isMpegSync(bytes, 0) || Boolean(fileName && /\.mp3$/i.test(fileName));
}

export function parseMp3(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const bloat: BloatSlice[] = [];
  const id3Frames: Id3Frame[] = [];
  const mpegFrames: MpegFrame[] = [];
  let id3Version: string | undefined;
  let title: string | undefined;
  let artist: string | undefined;
  let audioStart = 0;

  if (bytes.length >= 3 && bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) {
    if (bytes.length < 10) {
      addRegion(regions, {
        id: 'id3-header',
        name: 'Partial ID3 header',
        start: 0,
        end: bytes.length - 1,
        colorIndex: 1,
        category: 'header',
        summary: `ID3 marker is present, but the ${bytes.length}-byte header is incomplete.`,
        fields: [{ key: 'Magic', value: 'ID3', offset: 0, length: Math.min(3, bytes.length) }],
      });
      diagnostics.push({
        severity: 'error',
        code: 'TRUNCATED_ID3_HEADER',
        message: `ID3v2 header requires 10 bytes; found ${bytes.length}.`,
        start: 0,
        end: bytes.length - 1,
      });
      return {
        formatId: 'mp3',
        formatName: 'MP3 Audio',
        summary: 'Truncated ID3v2 header.',
        regions,
        diagnostics,
        bloat,
        data: { id3Frames, mpegFrames, durationSeconds: 0, averageBitrateKbps: 0 } satisfies Mp3Data,
      };
    }

    const majorVersion = bytes[3];
    const revision = bytes[4];
    const flags = bytes[5];
    const tagSize = readSynchsafe(bytes, 6);
    id3Version = `2.${majorVersion}.${revision}`;
    addRegion(regions, {
      id: 'id3-header',
      name: `ID3v2.${majorVersion} header`,
      start: 0,
      end: 9,
      colorIndex: 1,
      category: 'header',
      summary: `ID3v2.${majorVersion}.${revision} tag header @ ${hexOffset(0, 2)}.`,
      fields: [
        { key: 'Magic', value: 'ID3', offset: 0, length: 3 },
        { key: 'Version', value: id3Version, offset: 3, length: 2 },
        { key: 'Flags', value: `0x${flags.toString(16).padStart(2, '0')}`, offset: 5, length: 1 },
        { key: 'Tag size', value: tagSize === null ? 'invalid synchsafe integer' : `${tagSize} bytes`, offset: 6, length: 4 },
      ],
    });

    if (majorVersion !== 3 && majorVersion !== 4) {
      diagnostics.push({
        severity: 'warning',
        code: 'UNSUPPORTED_ID3_VERSION',
        message: `ID3v2.${majorVersion} frame layouts are not decoded; audio scanning starts after the header.`,
        start: 3,
        end: 4,
      });
      audioStart = 10;
    } else if (tagSize === null) {
      diagnostics.push({
        severity: 'error',
        code: 'INVALID_ID3_TAG_SIZE',
        message: 'ID3 tag size contains a byte with its high bit set; frame parsing was skipped.',
        start: 6,
        end: 9,
      });
      audioStart = 10;
    } else {
      const declaredTagEnd = 10 + tagSize;
      const tagEnd = Math.min(bytes.length, declaredTagEnd);
      const hasFooter = majorVersion === 4 && (flags & 0x10) !== 0;
      const frameContentEnd = Math.max(10, tagEnd - (hasFooter && declaredTagEnd <= bytes.length ? 10 : 0));
      audioStart = tagEnd;

      if (declaredTagEnd > bytes.length) {
        diagnostics.push({
          severity: 'error',
          code: 'TRUNCATED_ID3_TAG',
          message: `ID3 tag declares ${tagSize} payload bytes but only ${bytes.length - 10} remain.`,
          start: 6,
          end: bytes.length - 1,
        });
      }

      let position = 10;
      let frameIndex = 0;
      while (position < frameContentEnd) {
        const remaining = frameContentEnd - position;
        if (remaining < 10) {
          const isPadding = bytes.subarray(position, frameContentEnd).every((byte) => byte === 0);
          if (isPadding) {
            addRegion(regions, {
              id: 'id3-padding',
              name: 'ID3 padding',
              start: position,
              end: frameContentEnd - 1,
              colorIndex: 6,
              category: 'padding',
              summary: `${remaining} bytes of zero-filled ID3 padding.`,
            });
          } else {
            diagnostics.push({
              severity: 'warning',
              code: 'TRUNCATED_ID3_FRAME_HEADER',
              message: `${remaining} trailing tag bytes cannot hold a complete ID3 frame header.`,
              start: position,
              end: frameContentEnd - 1,
            });
          }
          break;
        }

        const isPadding = bytes[position] === 0 && bytes[position + 1] === 0 && bytes[position + 2] === 0 && bytes[position + 3] === 0;
        if (isPadding) {
          const paddingStart = position;
          while (position < frameContentEnd && bytes[position] === 0) position++;
          addRegion(regions, {
            id: 'id3-padding',
            name: 'ID3 padding',
            start: paddingStart,
            end: position - 1,
            colorIndex: 6,
            category: 'padding',
            summary: `${position - paddingStart} bytes of zero-filled ID3 padding.`,
          });
          break;
        }

        const id = String.fromCharCode(...bytes.subarray(position, position + 4));
        if (!/^[A-Z0-9]{4}$/.test(id)) {
          diagnostics.push({
            severity: 'warning',
            code: 'INVALID_ID3_FRAME_ID',
            message: `Invalid ID3 frame identifier at ${hexOffset(position, 2)}; remaining tag bytes were skipped.`,
            start: position,
            end: position + 3,
          });
          break;
        }

        const rawSize = majorVersion === 4 ? readSynchsafe(bytes, position + 4) : readUint32BE(bytes, position + 4);
        if (rawSize === null) {
          diagnostics.push({
            severity: 'error',
            code: 'INVALID_ID3_FRAME_SIZE',
            message: `${id} frame size is not a valid synchsafe integer.`,
            start: position + 4,
            end: position + 7,
          });
          break;
        }

        const payloadStart = position + 10;
        const declaredFrameEnd = payloadStart + rawSize;
        const boundedFrameEnd = Math.min(frameContentEnd, declaredFrameEnd);
        const frame: Id3Frame = {
          id,
          name: TEXT_FRAME_NAMES[id] ?? (id === 'APIC' ? 'Attached picture' : id),
          start: position,
          end: Math.max(position + 9, boundedFrameEnd - 1),
          payloadStart,
          payloadSize: Math.max(0, boundedFrameEnd - payloadStart),
        };

        if (declaredFrameEnd > frameContentEnd) {
          diagnostics.push({
            severity: 'error',
            code: 'TRUNCATED_ID3_FRAME',
            message: `${id} declares ${rawSize} payload bytes beyond the available tag data.`,
            start: position,
            end: frame.end,
          });
        }

        if (frame.payloadSize > 0 && (id === 'TIT2' || id === 'TPE1')) {
          const encoding = bytes[payloadStart];
          frame.text = decodeText(bytes.subarray(payloadStart + 1, boundedFrameEnd), encoding);
          if (id === 'TIT2') title = frame.text;
          if (id === 'TPE1') artist = frame.text;
        } else if (id === 'APIC') {
          Object.assign(frame, parseApic(bytes, payloadStart, boundedFrameEnd));
        }

        const colorIndex: ColorIndex = id === 'APIC' ? 5 : id[0] === 'T' ? 2 : 6;
        addRegion(regions, {
          id: `id3-frame-${frameIndex}`,
          name: `${frame.name} (${id})`,
          start: frame.start,
          end: frame.end,
          colorIndex,
          category: id === 'APIC' ? 'payload' : 'metadata',
          summary: frame.text
            ? `${frame.name}: ${frame.text}`
            : id === 'APIC'
              ? `Embedded ${frame.mimeType ?? 'image'} artwork (${frame.imageBytes ?? 0} image bytes).`
              : `${id} ID3 frame (${frame.payloadSize} payload bytes).`,
          fields: [
            { key: 'Frame ID', value: id, offset: frame.start, length: 4 },
            { key: 'Frame size', value: `${rawSize} bytes`, offset: frame.start + 4, length: 4 },
            ...(frame.text ? [{ key: frame.name, value: frame.text, offset: payloadStart + 1 }] : []),
            ...(id === 'APIC'
              ? [
                  { key: 'MIME type', value: frame.mimeType ?? 'unknown', offset: payloadStart + 1 },
                  { key: 'Picture type', value: String(frame.pictureType ?? 'unknown'), offset: payloadStart },
                  { key: 'Image bytes', value: String(frame.imageBytes ?? 0), offset: frame.end - Math.max(0, (frame.imageBytes ?? 1) - 1) },
                ]
              : []),
          ],
        });

        id3Frames.push(frame);
        if (id === 'APIC') {
          const imageBytes = frame.imageBytes ?? 0;
          bloat.push({
            label: `APIC artwork (${imageBytes} B)`,
            bytes: frame.end - frame.start + 1,
            colorIndex: 5,
            regionId: `id3-frame-${frameIndex}`,
            ...(imageBytes > APIC_BLOAT_THRESHOLD
              ? { hint: 'Large embedded album art; consider resizing or removing it.' }
              : {}),
          });
          if (imageBytes > APIC_BLOAT_THRESHOLD) {
            diagnostics.push({
              severity: 'warning',
              code: 'APIC_ARTWORK_BLOAT',
              message: `Embedded album art is ${imageBytes} bytes, exceeding the ${APIC_BLOAT_THRESHOLD}-byte review threshold.`,
              start: frame.start,
              end: frame.end,
            });
          }
        }

        frameIndex++;
        if (declaredFrameEnd > frameContentEnd) break;
        position = declaredFrameEnd;
      }

      if (hasFooter && declaredTagEnd <= bytes.length && tagSize >= 10) {
        const footerStart = declaredTagEnd - 10;
        addRegion(regions, {
          id: 'id3-footer',
          name: 'ID3v2.4 footer',
          start: footerStart,
          end: declaredTagEnd - 1,
          colorIndex: 1,
          category: 'trailer',
          summary: 'Optional ID3v2.4 tag footer.',
        });
      }
    }
  }

  let cursor = audioStart;
  let timelineStartSeconds = 0;
  while (cursor < bytes.length) {
    const frameStart = findNextMpegFrame(bytes, cursor);
    if (frameStart < 0) {
      const remaining = bytes.length - cursor;
      if (remaining > 0) {
        const isPartialSync = remaining < 4 && isMpegSync(bytes, cursor);
        const name = isPartialSync ? 'Truncated MPEG header' : 'Unparsed trailing data';
        addRegion(regions, {
          id: `audio-tail-${cursor}`,
          name,
          start: cursor,
          end: bytes.length - 1,
          colorIndex: 8,
          category: 'trailer',
          summary: `${remaining} bytes after the last complete MPEG frame.`,
        });
        diagnostics.push({
          severity: isPartialSync ? 'error' : 'warning',
          code: isPartialSync ? 'TRUNCATED_MPEG_HEADER' : 'UNPARSED_AUDIO_DATA',
          message: isPartialSync
            ? 'MPEG sync is present, but the four-byte audio header is incomplete.'
            : `${remaining} bytes do not form a recognized MPEG audio frame.`,
          start: cursor,
          end: bytes.length - 1,
        });
      }
      break;
    }

    if (frameStart > cursor) {
      addRegion(regions, {
        id: `audio-gap-${cursor}`,
        name: 'Unparsed audio gap',
        start: cursor,
        end: frameStart - 1,
        colorIndex: 8,
        category: 'trailer',
        summary: `${frameStart - cursor} unrecognized bytes before the next MPEG frame.`,
      });
      diagnostics.push({
        severity: 'warning',
        code: 'UNPARSED_AUDIO_DATA',
        message: `${frameStart - cursor} bytes before the next MPEG frame are not recognized.`,
        start: cursor,
        end: frameStart - 1,
      });
    }

    const header = parseMpegHeader(bytes, frameStart);
    if (!header) {
      cursor = frameStart + 1;
      continue;
    }

    const frameEnd = Math.min(bytes.length - 1, frameStart + header.frameSize - 1);
    const complete = frameStart + header.frameSize <= bytes.length;
    const frameIndex = mpegFrames.length;
    const frame: MpegFrame = {
      start: frameStart,
      end: frameEnd,
      size: frameEnd - frameStart + 1,
      version: header.version,
      layer: header.layer,
      bitrateKbps: header.bitrateKbps,
      sampleRate: header.sampleRate,
      channelMode: header.channelMode,
      durationSeconds: header.samplesPerFrame / header.sampleRate,
      timelineStartSeconds,
      complete,
    };
    mpegFrames.push(frame);
    addRegion(regions, {
      id: `mpeg-frame-${frameIndex}`,
      name: `MPEG frame ${frameIndex + 1}`,
      start: frame.start,
      end: frame.end,
      colorIndex: 4,
      category: 'payload',
      summary: `${frame.version} Layer ${frame.layer}, ${frame.bitrateKbps} kbps, ${frame.sampleRate} Hz @ ${timelineStartSeconds.toFixed(3)} s.`,
      fields: [
        { key: 'MPEG version', value: frame.version, offset: frame.start + 1, length: 1 },
        { key: 'Layer', value: frame.layer, offset: frame.start + 1, length: 1 },
        { key: 'Bitrate', value: `${frame.bitrateKbps} kbps`, offset: frame.start + 2, length: 1 },
        { key: 'Sample rate', value: `${frame.sampleRate} Hz`, offset: frame.start + 2, length: 1 },
        { key: 'Channel mode', value: frame.channelMode, offset: frame.start + 3, length: 1 },
        { key: 'Frame size', value: `${header.frameSize} bytes`, offset: frame.start, length: 4 },
        { key: 'Timeline', value: `${timelineStartSeconds.toFixed(3)}–${(timelineStartSeconds + frame.durationSeconds).toFixed(3)} s` },
      ],
    });

    if (!complete) {
      diagnostics.push({
        severity: 'error',
        code: 'TRUNCATED_MPEG_FRAME',
        message: `MPEG header declares a ${header.frameSize}-byte frame, but only ${frame.size} bytes remain.`,
        start: frame.start,
        end: frame.end,
      });
      break;
    }

    timelineStartSeconds += frame.durationSeconds;
    cursor = frameStart + header.frameSize;
  }

  if (mpegFrames.length === 0 && bytes.length > 0 && diagnostics.length === 0) {
    diagnostics.push({
      severity: 'warning',
      code: 'NO_MPEG_AUDIO_FRAMES',
      message: 'No MPEG audio frames were found in the input.',
      start: 0,
      end: bytes.length - 1,
    });
  }

  const totalFrameBytes = mpegFrames.reduce((sum, frame) => sum + frame.size, 0);
  const totalBitrate = mpegFrames.reduce((sum, frame) => sum + frame.bitrateKbps, 0);
  const averageBitrateKbps = mpegFrames.length ? totalBitrate / mpegFrames.length : 0;
  const durationSeconds = mpegFrames.reduce((sum, frame) => sum + frame.durationSeconds, 0);
  const data: Mp3Data = { id3Version, title, artist, id3Frames, mpegFrames, durationSeconds, averageBitrateKbps };
  const id3Summary = [title, artist].filter(Boolean).join(' — ');
  const audioSummary = mpegFrames.length
    ? `${mpegFrames.length} MPEG frames, ${durationSeconds.toFixed(2)} s, ${Math.round(averageBitrateKbps)} kbps average, ${totalFrameBytes} audio bytes`
    : 'no MPEG audio frames';

  return {
    formatId: 'mp3',
    formatName: 'MP3 Audio',
    summary: `${id3Version ? `ID3v${id3Version}${id3Summary ? ` · ${id3Summary}` : ''}; ` : ''}${audioSummary}.`,
    regions,
    diagnostics,
    bloat,
    data,
  };
}
