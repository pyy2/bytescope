import type { SampleFixture } from '../../core/types';

function shortText(text: string): number[] {
  const utf8 = new TextEncoder().encode(text);
  return [0x8c, utf8.length, ...utf8];
}

// Both small protocol 4 fixtures fit in a single frame with a one-byte size.
function framed(body: number[]): Uint8Array {
  return Uint8Array.of(0x80, 4, 0x95, body.length, 0, 0, 0, 0, 0, 0, 0, ...body);
}

export const pickleSamples: SampleFixture[] = [
  {
    id: 'sensor-record',
    name: 'Sensor readings',
    fileName: 'north-station.pkl',
    description: 'A protocol 4 dictionary with a station name and two integer readings.',
    build: () => framed([
      0x7d, 0x94, 0x28,
      ...shortText('sensor'), 0x94, ...shortText('north'), 0x94,
      ...shortText('readings'), 0x94, 0x5d, 0x94, 0x28,
      0x4b, 19, 0x4b, 21, 0x65, 0x75, 0x2e,
    ]),
  },
  {
    id: 'quarantined-handler',
    name: 'Quarantined callback',
    fileName: 'handler-registry.pickle',
    description: 'A saved callback registry contains a disabled posix.system handler. Loading the record never calls the handler.',
    build: () => framed([
      0x7d, 0x94, 0x28,
      ...shortText('record'), 0x94, ...shortText('quarantined handler'), 0x94,
      ...shortText('handler'), 0x94, ...shortText('posix'), 0x94,
      ...shortText('system'), 0x94, 0x93, 0x94,
      ...shortText('enabled'), 0x94, 0x89, 0x75, 0x2e,
    ]),
  },
];
