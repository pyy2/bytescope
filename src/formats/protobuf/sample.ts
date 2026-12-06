import type { SampleFixture } from '../../core/types';

function weatherReading(): Uint8Array {
  return Uint8Array.of(
    0x08, 0x96, 0x01,                         // sequence = 150
    0x12, 0x05, 0x72, 0x69, 0x64, 0x67, 0x65, // station = "ridge"
    0x18, 0x0d,                               // signed delta = -7 (ZigZag)
    0x25, 0x00, 0x00, 0xa4, 0x41,             // temperature = 20.5 (float)
    0x29, 0x00, 0x00, 0x00, 0x00,             // humidity = 48.5 (double)
          0x00, 0x40, 0x48, 0x40,
  );
}

export const protobufSamples: SampleFixture[] = [
  {
    id: 'ridge-reading', name: 'Ridge weather reading', fileName: 'ridge.pb',
    description: 'Station telemetry with a sequence number, name, signed delta, temperature and humidity.',
    build: weatherReading,
  },
  {
    id: 'padded-counter', name: 'Padded sensor counter', fileName: 'padded.binpb',
    description: 'A sensor emits a ten-byte encoding of counter value 1 before its station name.',
    build: () => Uint8Array.of(
      0x08, 0x81, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x80, 0x00,
      0x12, 0x04, 0x65, 0x61, 0x73, 0x74,
    ),
  },
];
