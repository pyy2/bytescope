import type { SampleFixture } from '../../core/types';

const encoder = new TextEncoder();

function int32(value: number): number[] {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setInt32(0, value, true);
  return Array.from(bytes);
}

function double(value: number): number[] {
  const bytes = new Uint8Array(8);
  new DataView(bytes.buffer).setFloat64(0, value, true);
  return Array.from(bytes);
}

function string(value: string) {
  const text = encoder.encode(value);
  return [...int32(text.length + 1), ...text, 0];
}

function element(tag: number, key: string, value: number[]) {
  return [tag, ...encoder.encode(key), 0, ...value];
}

function document(...elements: number[][]) {
  const body = elements.flat();
  return [...int32(body.length + 5), ...body, 0];
}

function observation() {
  return new Uint8Array(document(
    element(7, '_id', [0x65, 0xbd, 0x12, 0xa0, 0x91, 0xd2, 0x03, 0x0c, 0x8b, 0, 0, 1]),
    element(2, 'station', string('Reef 04')),
    element(3, 'reading', document(
      element(1, 'tempC', double(21.75)),
      element(4, 'depths', document(
        element(16, '0', int32(12)),
        element(16, '1', int32(36)),
      )),
    )),
  ));
}

function damagedObservation() {
  return new Uint8Array(document(
    element(3, 'sensor', document(
      element(2, 'model', [...int32(4096), ...encoder.encode('CTD'), 0]),
    )),
    element(8, 'online', [1]),
  ));
}

export const bsonSamples: SampleFixture[] = [
  {
    id: 'reef-observation', name: 'Reef observation', fileName: 'reef-observation.bson',
    description: 'A station record with an ObjectId, a temperature reading and two sampling depths.',
    build: observation,
  },
  {
    id: 'damaged-sensor', name: 'Damaged sensor record', fileName: 'damaged-sensor.bson',
    description: 'A sensor model claims 4,096 bytes inside a short subdocument. The online flag survives.',
    build: damagedObservation,
  },
];
