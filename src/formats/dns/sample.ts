import type { SampleFixture } from '../../core/types';

function buildResponse(): Uint8Array {
  return Uint8Array.from([
    0x4a, 0x31, 0x85, 0x00, 0, 1, 0, 2, 0, 0, 0, 0,
    // Question: www.example.com. IN A
    3, 119, 119, 119, 7, 101, 120, 97, 109, 112, 108, 101, 3, 99, 111, 109, 0,
    0, 1, 0, 1,
    // CNAME owner points to the question. "edge" shares the example.com suffix.
    0xc0, 12, 0, 5, 0, 1, 0, 0, 1, 44, 0, 7, 4, 101, 100, 103, 101, 0xc0, 16,
    // A record owner points back to the CNAME's RDATA.
    0xc0, 45, 0, 1, 0, 1, 0, 0, 1, 44, 0, 4, 192, 0, 2, 42,
  ]);
}

export const dnsSamples: SampleFixture[] = [
  {
    id: 'dns-alias',
    name: 'Authoritative alias response',
    fileName: 'alias.dns',
    description: 'Follow www.example.com through its compressed CNAME to an IPv4 address.',
    build: buildResponse,
  },
  {
    id: 'dns-short-address',
    name: 'Incomplete IPv4 answer',
    fileName: 'short-address.dns',
    description: 'A complete response frame carries only three octets in its final A record.',
    build: () => {
      const bytes = buildResponse().subarray(0, 67);
      bytes[63] = 3;
      return bytes;
    },
  },
];
