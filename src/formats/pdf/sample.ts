import type { SampleFixture } from '../../core/types';

function buildDocument(withMetadata: boolean) {
  const drawing = '0.2 0.5 0.8 rg 20 20 80 50 re f\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 100] /Resources << >> /Contents 4 0 R >>',
    `<< /Length ${drawing.length} >>\nstream\n${drawing}endstream`,
  ];
  if (withMetadata) objects.push('<< /Author (Internal Review) /Subject (Pre-release draft) >>');
  let document = '%PDF-1.4\n';
  const offsets = objects.map((body, index) => {
    const offset = document.length;
    document += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = document.length;
  document += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) document += `${String(offset).padStart(10, '0')} 00000 n \n`;
  document += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${withMetadata ? '/Info 5 0 R ' : ''}>>\n`;
  document += `startxref\n${xref}\n%%EOF\n`;
  if (withMetadata) document += 'Internal distribution list: editorial review\n';
  return new TextEncoder().encode(document);
}

export const samples: SampleFixture[] = [
  {
    id: 'page', name: 'Painted page', fileName: 'page.pdf',
    description: 'One vector rectangle with a classic cross-reference table.',
    build: () => buildDocument(false),
  },
  {
    id: 'draft', name: 'Review copy', fileName: 'draft.pdf',
    description: 'A draft retains its author and a distribution note after EOF.',
    build: () => buildDocument(true),
  },
];
