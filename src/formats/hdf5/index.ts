import type { FormatPlugin } from '../../core/types';
import { Hdf5Lens } from './Lens';
import { detectHdf5, parseHdf5 } from './parser';
import { hdf5Samples } from './sample';

export const format: FormatPlugin = {
  id: 'hdf5',
  name: 'HDF5 Scientific Data',
  extensions: ['h5', 'hdf5'],
  tagline: 'Follow group metadata, heap addresses and B-tree indexes through the file.',
  detect: detectHdf5,
  parse: parseHdf5,
  Lens: Hdf5Lens,
  samples: hdf5Samples,
};
