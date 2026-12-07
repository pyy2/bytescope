import type { SampleFixture } from '../../core/types';

// NumPy pads the literal with spaces and ends the header with a line feed.
function pack(dictionary: string, payload: Uint8Array): Uint8Array {
  const header = new TextEncoder().encode(dictionary);
  const dataStart = Math.ceil((10 + header.length + 1) / 64) * 64;
  const bytes = new Uint8Array(dataStart + payload.length);
  bytes.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0]);
  new DataView(bytes.buffer).setUint16(8, dataStart - 10, true);
  bytes.fill(0x20, 10, dataStart - 1);
  bytes.set(header, 10);
  bytes[dataStart - 1] = 0x0a;
  bytes.set(payload, dataStart);
  return bytes;
}

function buildTemperatures(): Uint8Array {
  const readings = [
    12.5, 14, 16.25, 18, 17.5, 15,
    11.75, 13.5, 15, 17.25, 16, 14.25,
    9.5, 10.25, 12, 14.5, 13.75, 12.5,
    7.25, 8, 10.5, 12.75, 12, 10,
  ];
  const payload = new Uint8Array(readings.length * 4);
  const view = new DataView(payload.buffer);
  readings.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return pack("{'descr': '<f4', 'fortran_order': False, 'shape': (4, 6), }", payload);
}

function buildObjectLabels(): Uint8Array {
  // Protocol 4 payload from np.save(np.array(["north", "south"], dtype=object)).
  const pickle =
    'gASVmgAAAAAAAACMFm51bXB5Ll9jb3JlLm11bHRpYXJyYXmUjAxfcmVjb25zdHJ1Y3SUk5SM' +
    'BW51bXB5lIwHbmRhcnJheZSTlEsAhZRDAWKUh5RSlChLAUsChZRoA4wFZHR5cGWUk5SMAk84' +
    'lImIh5RSlChLA4wBfJROTk5K/////0r/////Sz90lGKJXZQojAVub3J0aJSMBXNvdXRolGV0lGIu';
  return pack("{'descr': '|O', 'fortran_order': False, 'shape': (2,), }",
    Uint8Array.from(atob(pickle), char => char.charCodeAt(0)));
}

export const npySamples: SampleFixture[] = [
  {
    id: 'temperature-grid',
    name: 'Station temperatures',
    fileName: 'station-temperatures.npy',
    description: 'Four weather stations by six observations, stored as little-endian float32.',
    build: buildTemperatures,
  },
  {
    id: 'object-labels',
    name: 'Pickled station labels',
    fileName: 'station-labels.npy',
    description: 'Two labels saved with object dtype. Loading them invokes Python reconstruction hooks.',
    build: buildObjectLabels,
  },
  {
    id: 'shape-overflow',
    name: 'Overflowing tensor extent',
    fileName: 'overflow-grid.npy',
    description: 'A float32 grid declares exactly 2⁶⁴ bytes of storage. The file contains one float.',
    build: () => pack("{'descr': '<f4', 'fortran_order': False, 'shape': (4294967296, 1073741824), }",
      new Uint8Array([0, 0, 128, 63])),
  },
];
