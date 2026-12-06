import type { SampleFixture } from '../../core/types';

// Public DER encoding of a self-signed P-256 certificate.
const certificate =
  'MIIBSzCB8QICEAEwCgYIKoZIzj0EAwIwMTESMBAGA1UECgwJQnl0ZVNjb3BlMRswGQYDVQQD' +
  'DBJsYWIuYnl0ZXNjb3BlLnRlc3QwHhcNMjYxMjA2MjA0NDU4WhcNMzYxMjAzMjA0NDU4WjAx' +
  'MRIwEAYDVQQKDAlCeXRlU2NvcGUxGzAZBgNVBAMMEmxhYi5ieXRlc2NvcGUudGVzdDBZMBMG' +
  'ByqGSM49AgEGCCqGSM49AwEHA0IABNrm9ZOeOqYDqlo7R65upEmQOuVfZhTu7SWdfQXY13kw' +
  'F5bTFG7HVnkCBMpruQVY8mKmvqbH124mB8pWONZoILowCgYIKoZIzj0EAwIDSQAwRgIhAL15' +
  'DXkc/DAE21muo2ladNWfDABsCJw2qnaWe0MnX64TAiEAk//xaRpcecD7+tyAvRPD+XA2HGze' +
  'pafYACg7qn1MhB0=';

function buildCertificate(): Uint8Array {
  return Uint8Array.from(atob(certificate), char => char.charCodeAt(0));
}

export const derSamples: SampleFixture[] = [
  {
    id: 'lab-certificate',
    name: 'Lab signing certificate',
    fileName: 'lab.cer',
    description: 'Self-signed X.509 certificate for lab.bytescope.test with a P-256 public key.',
    build: buildCertificate,
  },
  {
    id: 'certificate-overlay',
    name: 'Certificate with an appended note',
    fileName: 'annotated.crt',
    description: 'A distribution note follows the signature, outside the declared certificate length.',
    build: () => {
      const cert = buildCertificate();
      const note = new TextEncoder().encode('\nInternal distribution only\n');
      const bytes = new Uint8Array(cert.length + note.length);
      bytes.set(cert);
      bytes.set(note, cert.length);
      return bytes;
    },
  },
];
