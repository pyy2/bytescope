import type { FormatPlugin } from '../../core/types';
import { DicomLens } from './Lens';
import { detectDicom, parseDicom } from './parser';
import { dicomSamples } from './sample';

export const format: FormatPlugin = {
  id: 'dicom',
  name: 'DICOM Medical Image',
  extensions: ['dcm', 'dicom'],
  tagline: 'Inspect image elements, pixel bytes, and patient metadata',
  detect: detectDicom,
  parse: parseDicom,
  Lens: DicomLens,
  samples: dicomSamples,
};
