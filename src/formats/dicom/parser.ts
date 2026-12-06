import type { ByteRegion, DecodedField, FormatDiagnostic, ParsedFile } from '../../core/types';
import { formatByteSize, hex2 } from '../../core/rangeIndex';

const explicitLE = '1.2.840.10008.1.2.1';
const explicitBE = '1.2.840.10008.1.2.2';
// These transfer syntaxes retain Explicit VR Little Endian element headers.
const encapsulatedSyntaxes = new Set([
  '1.2.840.10008.1.2.4.50', '1.2.840.10008.1.2.4.51', // JPEG
  '1.2.840.10008.1.2.4.57', '1.2.840.10008.1.2.4.70', // JPEG Lossless
  '1.2.840.10008.1.2.4.80', '1.2.840.10008.1.2.4.81', // JPEG-LS
  '1.2.840.10008.1.2.4.90', '1.2.840.10008.1.2.4.91', // JPEG 2000
  '1.2.840.10008.1.2.5', // RLE
]);
const shortVR = new Set('AE AS AT CS DA DS DT FD FL IS LO LT PN SH SL SS ST TM UI UL US'.split(' '));
const longVR = new Set('OB OD OF OL OV OW SQ SV UC UN UR UT UV'.split(' '));
const textVR = new Set('AE AS CS DA DS DT IS LO LT PN SH ST TM UC UI UR UT'.split(' '));
const maxElements = 4096;
const textPreviewBytes = 192;

const names: Record<string, string> = {
  '0002,0000': 'File Meta Information Group Length',
  '0002,0001': 'File Meta Information Version',
  '0002,0002': 'Media Storage SOP Class UID',
  '0002,0003': 'Media Storage SOP Instance UID',
  '0002,0010': 'Transfer Syntax UID',
  '0002,0012': 'Implementation Class UID',
  '0002,0013': 'Implementation Version Name',
  '0008,0005': 'Specific Character Set',
  '0008,0016': 'SOP Class UID',
  '0008,0018': 'SOP Instance UID',
  '0008,0020': 'Study Date',
  '0008,0030': 'Study Time',
  '0008,0050': 'Accession Number',
  '0008,0060': 'Modality',
  '0008,0064': 'Conversion Type',
  '0008,0070': 'Manufacturer',
  '0008,0090': 'Referring Physician Name',
  '0010,0010': 'Patient Name',
  '0010,0020': 'Patient ID',
  '0010,0030': 'Patient Birth Date',
  '0010,0040': 'Patient Sex',
  '0020,000D': 'Study Instance UID',
  '0020,000E': 'Series Instance UID',
  '0020,0010': 'Study ID',
  '0020,0011': 'Series Number',
  '0020,0013': 'Instance Number',
  '0020,0020': 'Patient Orientation',
  '0028,0002': 'Samples per Pixel',
  '0028,0004': 'Photometric Interpretation',
  '0028,0008': 'Number of Frames',
  '0028,0010': 'Rows',
  '0028,0011': 'Columns',
  '0028,0100': 'Bits Allocated',
  '0028,0101': 'Bits Stored',
  '0028,0102': 'High Bit',
  '0028,0103': 'Pixel Representation',
  '7FE0,0010': 'Pixel Data',
};

export interface DicomElement extends ByteRegion {
  tag: string;
  vr: string;
  valueStart: number;
  declaredLength: number;
  value: string;
  isMeta: boolean;
  sensitive: boolean;
}

export interface DicomData {
  elements: DicomElement[];
  encapsulated: boolean;
  transferSyntax?: string;
}

export function detectDicom(bytes: Uint8Array, _fileName?: string): boolean {
  return bytes.length >= 132 && bytes[128] === 0x44 && bytes[129] === 0x49
    && bytes[130] === 0x43 && bytes[131] === 0x4d;
}

function tagWord(n: number): string {
  return n.toString(16).toUpperCase().padStart(4, '0');
}

// Step over the Basic Offset Table and fragment items by their encoded lengths.
// A delimiter-like byte pattern inside a compressed fragment is ordinary data.
function inspectFragments(view: DataView, start: number) {
  let pos = start;
  let itemCount = 0;
  while (pos + 8 <= view.byteLength && itemCount <= 100_000) {
    const group = view.getUint16(pos, true);
    const item = view.getUint16(pos + 2, true);
    const length = view.getUint32(pos + 4, true);
    if (group !== 0xfffe) break;
    if (item === 0xe0dd && length === 0 && itemCount >= 2) {
      return { length: pos - start, count: itemCount - 1 };
    }
    if (item !== 0xe000 || length % 2 !== 0 || length > view.byteLength - pos - 8) break;
    if (itemCount === 0 ? length % 4 !== 0 : length === 0) break;
    pos += 8 + length;
    itemCount++;
  }
  return null;
}

function readValue(bytes: Uint8Array, view: DataView, start: number, length: number,
                   vr: string, littleEndian: boolean, decoder: TextDecoder): string {
  if (length === 0) return '';
  if (textVR.has(vr)) {
    const preview = bytes.subarray(start, start + Math.min(length, textPreviewBytes));
    return decoder.decode(preview).replace(/[\0 ]+$/, '') + (length > preview.length ? '…' : '');
  }
  if (vr === 'US' && length === 2) return String(view.getUint16(start, littleEndian));
  if (vr === 'SS' && length === 2) return String(view.getInt16(start, littleEndian));
  if (vr === 'UL' && length === 4) return String(view.getUint32(start, littleEndian));
  if (vr === 'SL' && length === 4) return String(view.getInt32(start, littleEndian));
  if (length <= 8) return Array.from(bytes.subarray(start, start + length), hex2).join(' ');
  return formatByteSize(length);
}

export function parseDicom(bytes: Uint8Array): ParsedFile {
  const regions: ByteRegion[] = [];
  const diagnostics: FormatDiagnostic[] = [];
  const data: DicomData = { elements: [], encapsulated: false };
  const size = bytes.length;
  const view = new DataView(bytes.buffer, bytes.byteOffset, size);
  let decoder = new TextDecoder();

  function finish(summary: string): ParsedFile {
    return {
      formatId: 'dicom', formatName: 'DICOM Medical Image', summary, regions, diagnostics, data,
      bloat: regions.map(r => ({
        label: r.name, bytes: r.end - r.start + 1, colorIndex: r.colorIndex, regionId: r.id,
      })),
    };
  }

  function issue(severity: FormatDiagnostic['severity'], code: string, message: string,
                 start: number, end: number) {
    const location = size ? { start, end } : {};
    diagnostics.push({ severity, code, message, ...location });
  }

  function remainder(start: number, message: string) {
    if (start >= size) return;
    regions.push({
      id: 'remainder', name: 'Unparsed bytes', start, end: size - 1,
      category: 'payload', colorIndex: 8, summary: message,
    });
  }

  if (size > 0) {
    const populated = bytes.subarray(0, 128).some(byte => byte !== 0);
    regions.push({
      id: 'preamble', name: 'File Preamble', start: 0, end: Math.min(127, size - 1),
      category: 'header', colorIndex: 1,
      summary: populated ? 'Preamble contains application-specific bytes.' : 'Zero-filled preamble.',
    });
  }
  if (size > 128) {
    regions.push({
      id: 'prefix', name: 'DICM Prefix', start: 128, end: Math.min(131, size - 1),
      category: 'header', colorIndex: 2,
      summary: 'The four-byte Part 10 signature begins at offset 128.',
    });
  }
  if (size < 132) {
    issue('error', 'TRUNCATED_HEADER', 'The preamble and DICM prefix require 132 bytes.',
      size > 128 ? 128 : 0, size - 1);
    return finish('Incomplete DICOM file header.');
  }
  if (!detectDicom(bytes)) {
    issue('error', 'INVALID_PREFIX', 'Expected DICM at offset 128.', 128, 131);
    remainder(132, 'The file prefix is invalid.');
    return finish('Invalid DICOM file prefix.');
  }

  let pos = 132;
  let inMeta = true;
  let littleEndian = true;
  let groupLength: DicomElement | undefined;

  function checkMetaEnd(end: number) {
    if (groupLength && groupLength.end + 1 + Number(groupLength.value) !== end) {
      issue('warning', 'META_LENGTH_MISMATCH', 'Group length disagrees with the file meta elements.',
        groupLength.valueStart, groupLength.end);
    }
  }

  while (pos < size) {
    const remaining = size - pos;
    if (data.elements.length >= maxElements) {
      issue('warning', 'ELEMENT_LIMIT', 'Element inspection limit reached.', pos, size - 1);
      remainder(pos, 'Remaining elements exceed the inspection limit.');
      break;
    }

    if (inMeta && remaining >= 2 && view.getUint16(pos, true) !== 2) {
      checkMetaEnd(pos);
      inMeta = false;
      if (!data.transferSyntax) {
        issue('warning', 'MISSING_TRANSFER_SYNTAX',
          'Missing Transfer Syntax UID. Attempting Explicit VR Little Endian.', pos, pos + 1);
      } else if (data.transferSyntax === explicitBE) {
        littleEndian = false;
      } else if (encapsulatedSyntaxes.has(data.transferSyntax)) {
        data.encapsulated = true;
      } else if (data.transferSyntax !== explicitLE) {
        issue('warning', 'UNSUPPORTED_TRANSFER_SYNTAX',
          'Dataset decoding is unavailable for this transfer syntax.', pos, size - 1);
        remainder(pos, 'Dataset uses an unsupported transfer syntax.');
        break;
      }
    }
    if (remaining < 8) {
      issue('error', 'TRUNCATED_ELEMENT_HEADER', 'Incomplete data element header.', pos, size - 1);
      remainder(pos, 'Partial element header.');
      break;
    }
    const group = view.getUint16(pos, littleEndian);
    const tag = tagWord(group) + ',' + tagWord(view.getUint16(pos + 2, littleEndian));
    const vr = String.fromCharCode(bytes[pos + 4], bytes[pos + 5]);
    const long = longVR.has(vr);
    if (!long && !shortVR.has(vr)) {
      issue('error', 'INVALID_VR', 'Unrecognized explicit value representation.', pos + 4, pos + 5);
      remainder(pos, 'Cannot determine the element length encoding.');
      break;
    }
    if (long && remaining < 12) {
      issue('error', 'TRUNCATED_ELEMENT_HEADER', vr + ' requires a 12-byte header.', pos, size - 1);
      remainder(pos, 'Partial long-form element header.');
      break;
    }
    if (long && view.getUint16(pos + 6) !== 0) {
      issue('warning', 'RESERVED_BYTES', 'Reserved VR header bytes should be zero.', pos + 6, pos + 7);
    }
    const lengthOffset = pos + (long ? 8 : 6);
    const declaredLength = long
      ? view.getUint32(lengthOffset, littleEndian)
      : view.getUint16(lengthOffset, littleEndian);
    const valueStart = lengthOffset + (long ? 4 : 2);
    const undefinedLength = declaredLength === 0xffffffff;
    const isPixel = tag === '7FE0,0010';
    const fragments = isPixel && undefinedLength && data.encapsulated
      ? inspectFragments(view, valueStart)
      : null;
    const length = fragments?.length ?? (undefinedLength ? 0 : Math.min(declaredLength, size - valueStart));
    const end = valueStart + length + (fragments ? 8 : 0) - 1;
    if (undefinedLength && !fragments) {
      issue('warning', 'UNDEFINED_LENGTH', 'Inspection stops at an undefined-length value.',
        lengthOffset, valueStart - 1);
    } else if (!undefinedLength && length < declaredLength) {
      issue('error', 'TRUNCATED_VALUE',
        '(' + tag + ') declares ' + declaredLength + ' bytes. Only ' + length + ' remain.',
        lengthOffset, valueStart - 1);
    } else if (length % 2) {
      issue('warning', 'ODD_VALUE_LENGTH', 'DICOM values require an even byte length.',
        lengthOffset, valueStart - 1);
    }

    const value = isPixel ? formatByteSize(length)
      : readValue(bytes, view, valueStart, length, vr, littleEndian, decoder);
    const sensitive = length > 0 && value !== '' && (group === 0x10 || vr === 'PN' || tag === '0008,0050');
    const name = names[tag] ?? ('Element (' + tag + ')');
    const fields: DecodedField[] = [
      { key: 'Tag', value: '(' + tag + ')', offset: pos, length: 4 },
      { key: 'VR', value: vr, offset: pos + 4, length: 2 },
    ];
    if (long) fields.push({ key: 'Reserved', value: String(view.getUint16(pos + 6)), offset: pos + 6, length: 2 });
    fields.push({
      key: 'Value length', value: undefinedLength ? 'Undefined' : String(declaredLength),
      offset: lengthOffset, length: long ? 4 : 2,
    });
    if (length) {
      fields.push({
        key: 'Value',
        value: sensitive ? 'Patient metadata (hidden)' : value,
        offset: valueStart,
        length,
      });
    }
    if (fragments) {
      fields.push({
        key: 'Sequence delimiter', value: `${fragments.count} encoded fragments`,
        offset: valueStart + length, length: 8,
      });
    }
    const element: DicomElement = {
      id: 'element-' + pos, name, tag, vr, isMeta: inMeta, sensitive,
      start: pos, end, valueStart, declaredLength, value,
      category: isPixel ? 'payload' : 'metadata',
      colorIndex: inMeta ? 3 : isPixel ? 6 : sensitive ? 7 : 4,
      summary: '(' + tag + ') · ' + vr + ' · ' + (undefinedLength ? 'Undefined length' : declaredLength + ' B'),
      fields,
    };
    data.elements.push(element);
    regions.push(element);
    if (sensitive) {
      issue('warning', 'PHI_METADATA', name + ' may contain identifying information. Review before sharing.',
        valueStart, end);
    }
    if (inMeta && tag === '0002,0010' && vr === 'UI') data.transferSyntax = value;
    if (inMeta && tag === '0002,0000' && vr === 'UL' && length === 4) groupLength = element;
    if (tag === '0008,0005' && value === 'ISO_IR 100') decoder = new TextDecoder('latin1');
    if (undefinedLength && !fragments) {
      remainder(valueStart, 'An undefined-length value requires item and delimiter parsing.');
      break;
    }
    pos = end + 1;
  }

  if (inMeta && pos === size) {
    checkMetaEnd(size);
    issue('error', 'MISSING_DATASET', 'File ended before the dataset.', size - 1, size - 1);
  }
  const modality = data.elements.find(e => e.tag === '0008,0060')?.value;
  return finish((modality ? modality + ' · ' : '') + data.elements.length + ' explicit VR elements inspected.');
}
