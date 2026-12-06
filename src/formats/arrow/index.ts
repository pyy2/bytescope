import type { FormatPlugin } from '../../core/types';
import { ArrowLens } from './Lens';
import { detectArrow, parseArrow } from './parser';
import { arrowSamples } from './sample';

export const format: FormatPlugin = {
  id: 'arrow',
  name: 'Apache Arrow IPC',
  extensions: ['arrow', 'ipc', 'feather'],
  tagline: 'Inspect IPC messages, column schemas, and aligned batch buffers',
  detect: detectArrow,
  parse: parseArrow,
  Lens: ArrowLens,
  samples: arrowSamples,
};
