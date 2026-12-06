import { createElement } from 'react';
import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { flattenRegions } from '../../../core/rangeIndex';
import { format } from '../index';
import { parseDer } from '../parser';
import { derSamples } from '../sample';

const certificate = derSamples[0].build();
const overlay = derSamples[1].build();

describe('ASN.1 DER / X.509', () => {
  it('detects a framed certificate by magic, and short DER by extension', () => {
    expect(format.detect(certificate, 'capture.bin')).toBe(true);
    for (const ext of format.extensions) {
      expect(format.detect(Uint8Array.of(48, 3, 2, 1, 1), 'short.' + ext.toUpperCase())).toBe(true);
    }
    expect(format.detect(overlay, 'overlay.crt')).toBe(true);
    for (const prefix of ['\x89PNG', 'SQLite format 3', '\0asm', '%PDF', 'PK\x03\x04', '\x7fELF']) {
      expect(format.detect(Uint8Array.from(prefix, c => c.charCodeAt(0)), 'data.bin')).toBe(false);
    }
    expect(format.detect(Uint8Array.of(48, 130, 1, 1))).toBe(false);
    expect(format.detect(Uint8Array.of(48, 2, 5, 3), 'bad.der')).toBe(false);
    expect(format.detect(new TextEncoder().encode('-----BEGIN CERTIFICATE-----'), 'pem.crt')).toBe(false);
  });

  it('maps certificate fields and OIDs to their exact encodings', () => {
    const parsed = parseDer(certificate);
    expect(parsed.diagnostics).toEqual([]);
    const nodes = flattenRegions(parsed.regions);
    const at = (n: number) => nodes.find(r => r.start === n);
    expect(at(0)).toMatchObject({ name: 'Certificate', end: 334 });
    expect(at(4)).toMatchObject({ name: 'TBSCertificate', end: 247 });
    expect(at(7)).toMatchObject({ name: 'Serial number', end: 10, summary: '4097' });
    expect(at(13)?.summary).toBe('1.2.840.10045.4.3.2 · ecdsa-with-SHA256');
    expect(at(76)?.summary).toBe('261206204458Z');
    expect(at(106)?.name).toBe('Subject');
    expect(at(132)?.summary).toBe('2.5.4.3 · commonName (CN)');
    expect(at(137)?.fields?.[2]).toEqual({ key: 'Value', offset: 139, length: 18, value: 'lab.bytescope.test' });
    expect(at(157)?.name).toBe('Subject public key info');
    expect(at(260)).toMatchObject({ name: 'Signature value', end: 334 });
  });

  it('isolates the overlay after the signed certificate', () => {
    const parsed = parseDer(overlay);
    expect(parsed.regions[0].end).toBe(certificate.length - 1);
    expect(parsed.diagnostics).toEqual([expect.objectContaining({
      code: 'TRAILING_BYTES', start: certificate.length, end: overlay.length - 1,
    })]);
    expect(parsed.regions[1]).toMatchObject({ category: 'trailer', start: certificate.length });
  });

  it('keeps every prefix and malformed field within its enclosing buffer', () => {
    for (let i = 0; i <= certificate.length; i++) {
      const parsed = parseDer(certificate.subarray(0, i));
      if (i < certificate.length) expect(parsed.diagnostics.length).toBeGreaterThan(0);
      for (const node of flattenRegions(parsed.regions)) {
        expect(node.start >= 0 && node.start <= node.end && node.end < i).toBe(true);
      }
    }
    const invalid = [
      [[48, 128], 'INDEFINITE_LENGTH'],
      [[48, 129, 2, 5, 0], 'NON_MINIMAL_LENGTH'],
      [[48, 2, 31, 129], 'TRUNCATED_TAG'],
      [[6, 1, 129], 'INVALID_OID'],
      [[3, 2, 3, 7], 'INVALID_BIT_STRING'],
    ] as const;
    for (const [bytes, code] of invalid) {
      expect(parseDer(Uint8Array.from(bytes)).diagnostics[0].code).toBe(code);
    }
  });

  it('links the certificate map and TLV segments to hex selection in both directions', () => {
    const parsed = parseDer(certificate);
    const onSelect = vi.fn();
    const props = { parsed, bytes: certificate, onSelect };
    const view = render(createElement(format.Lens, {
      ...props,
      selection: { regionId: null, activeBytes: [], hoverByte: null },
    }));
    fireEvent.click(view.getByRole('button', { name: 'Subject' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tlv-106', activeBytes: [106] });

    view.rerender(createElement(format.Lens, {
      ...props,
      selection: { regionId: 'tlv-137', activeBytes: [140], hoverByte: null },
    }));
    expect(view.getByRole('button', { name: 'Value 18 B' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(view.getByRole('button', { name: 'Length 1 B' }));
    expect(onSelect).toHaveBeenLastCalledWith({ regionId: 'tlv-137', activeBytes: [138] });
    view.unmount();
  });

  it('decodes multi-byte first OID components, RSA and SHA-256', () => {
    for (const [value, expected] of [
      [[0x88, 0x37, 3], '2.999.3'],
      [[42, 134, 72, 134, 247, 13, 1, 1, 1], '1.2.840.113549.1.1.1 · rsaEncryption'],
      [[96, 134, 72, 1, 101, 3, 4, 2, 1], '2.16.840.1.101.3.4.2.1 · SHA-256'],
    ] as const) {
      expect(parseDer(Uint8Array.of(6, value.length, ...value)).regions[0].summary).toBe(expected);
    }
  });
});
