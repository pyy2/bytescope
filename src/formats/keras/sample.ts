import type { SampleFixture } from '../../core/types';
import { HDF5_SIGNATURE, metadataChecksum } from '../hdf5/parser';
import { crc32 } from '../png/parser';

const encoder = new TextEncoder();
const word = (n: number) => [n & 255, (n >>> 8) & 255];
const dword = (n: number) => [...word(n), ...word(n >>> 16)];
const address = (n: number) => [...dword(n), 0, 0, 0, 0];

interface Entry {
  name: string;
  bytes: Uint8Array;
}

function pack(entries: Entry[]) {
  const locals: number[] = [];
  const directory: number[] = [];
  for (const entry of entries) {
    const offset = locals.length;
    const name = encoder.encode(entry.name);
    const size = entry.bytes.length;
    const crc = crc32(entry.bytes, 0, size);
    // UTF-8 names, STORE, DOS timestamp 2025-01-01 at noon.
    const header = [...word(20), ...word(0x800), ...word(0), ...word(0x6000), ...word(0x5a21),
      ...dword(crc), ...dword(size), ...dword(size), ...word(name.length), ...word(0)];
    locals.push(...dword(0x04034b50), ...header, ...name, ...entry.bytes);
    directory.push(...dword(0x02014b50), ...word(20), ...header, ...word(0), ...word(0),
      ...word(0), ...dword(0), ...dword(offset), ...name);
  }
  return Uint8Array.from([...locals, ...directory, ...dword(0x06054b50), ...dword(0),
    ...word(entries.length), ...word(entries.length), ...dword(directory.length),
    ...dword(locals.length), ...word(0)]);
}

// These layers have no trainable variables. Encode their empty vars groups
// as compact HDF5 groups with hard links and checksum-sealed v2 headers.
function weights(layerKeys: string[]) {
  const file = Array<number>(48).fill(0);
  function group(children: [string, number][] = []) {
    const offset = file.length;
    const messages = [2, 18, 0, 0, 0, 0, ...Array<number>(16).fill(255), 10, 2, 0, 1, 0, 0];
    for (const [name, target] of children) {
      const link = [1, 0, name.length, ...encoder.encode(name), ...address(target)];
      messages.push(6, ...word(link.length), 0, ...link);
    }
    const header = Uint8Array.from([79, 72, 68, 82, 2, 0, messages.length, ...messages]);
    file.push(...header, ...dword(metadataChecksum(header)));
    return offset;
  }
  const layers = group(layerKeys.map(key => [key, group([['vars', group()]])]));
  const root = group([['layers', layers], ['vars', group()]]);
  const superblock = Uint8Array.from([...HDF5_SIGNATURE, 3, 8, 8, 0, ...address(0),
    ...Array<number>(8).fill(255), ...address(file.length), ...address(root)]);
  const bytes = Uint8Array.from(file);
  bytes.set(superblock);
  bytes.set(dword(metadataChecksum(superblock)), 44);
  return bytes;
}

function tensor(source: string) {
  return {
    class_name: '__keras_tensor__',
    config: { shape: [null, 4], dtype: 'float32', keras_history: [source, 0, 0] },
  };
}

function layer(className: string, name: string, options: object, inputs: string[] = []) {
  const tensors = inputs.map(tensor);
  return {
    module: 'keras.layers',
    class_name: className,
    config: { name, dtype: 'float32', ...options },
    registered_name: null,
    name,
    inbound_nodes: inputs.length ? [{ args: tensors.length === 1 ? tensors : [tensors], kwargs: {} }] : [],
  };
}

function specimen(forensic: boolean) {
  const layers: object[] = [
    layer('InputLayer', 'signal', { batch_shape: [null, 4], sparse: false }),
    layer('ReLU', 'positive', {}, ['signal']),
    layer('Activation', 'smooth', { activation: 'tanh' }, ['signal']),
    layer('Add', 'blend', {}, ['positive', 'smooth']),
  ];
  const layerKeys = ['input_layer', 're_lu', 'activation', 'add'];
  if (forensic) {
    layers.push(
      layer('Lambda', 'transform', {
        function: { class_name: '__lambda__', config: { code: '', defaults: null, closure: null } },
      }, ['blend']),
      { ...layer('Calibrate', 'calibrate', {}, ['transform']), module: null, registered_name: 'Lab>Calibrate' },
    );
    layerKeys.push('lambda', 'calibrate');
  }
  const model = {
    module: 'keras.src.models.functional',
    class_name: 'Functional',
    config: {
      name: 'signal_mixer',
      trainable: true,
      layers,
      input_layers: ['signal', 0, 0],
      output_layers: [forensic ? 'calibrate' : 'blend', 0, 0],
    },
    registered_name: 'Functional',
    build_config: { input_shape: null },
  };
  const entries = [
    { name: 'metadata.json', bytes: encoder.encode(JSON.stringify({
      keras_version: '3.8.0', date_saved: '2025-01-01@12:00:00',
    })) },
    { name: 'config.json', bytes: encoder.encode(JSON.stringify(model)) },
    { name: 'model.weights.h5', bytes: weights(layerKeys) },
  ];
  if (forensic) entries.push({ name: '../notes.txt', bytes: encoder.encode('Forensic path marker\n') });
  return pack(entries);
}

export const kerasSamples: SampleFixture[] = [
  {
    id: 'signal-mixer', name: 'Signal mixer', fileName: 'signal-mixer.keras',
    description: 'A four-channel input branches through ReLU and tanh, then merges at an Add layer.',
    build: () => specimen(false),
  },
  {
    id: 'flagged-mixer', name: 'Flagged signal mixer', fileName: 'flagged-mixer.keras',
    description: 'An inert Lambda marker, a registered calibration layer, and a parent-relative member name.',
    build: () => specimen(true),
  },
];
