import type { SampleFixture } from '../../core/types';

function buildDocument(review: boolean) {
  const drawing = '0.2 0.5 0.8 rg 20 20 80 50 re f\n';
  const stream = (ops: string) => `<< /Length ${ops.length} >>\nstream\n${ops}endstream`;
  let document = '%PDF-1.4\n';
  function appendObject(number: number, body: string) {
    const offset = document.length;
    document += `${number} 0 obj\n${body}\nendobj\n`;
    return offset;
  }
  const rows = [
    appendObject(1, '<< /Type /Catalog /Pages 2 0 R >>'),
    appendObject(2, '<< /Type /Pages /Count 1 /Kids [3 0 R] >>'),
    appendObject(3, '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 120 100] /Resources << >> /Contents 4 0 R >>'),
    appendObject(4, stream(review ? '% Internal proof: unreleased plate 17\n' + drawing : drawing)),
  ];
  if (review) rows.push(appendObject(5, '<< /Author (Internal Review) /Subject (Pre-release draft) >>'));
  const row = (offset: number) => `${String(offset).padStart(10, '0')} 00000 n \n`;
  const xref = document.length;
  document += `xref\n0 ${rows.length + 1}\n0000000000 65535 f \n${rows.map(row).join('')}`;
  document += `trailer\n<< /Size ${rows.length + 1} /Root 1 0 R ${review ? '/Info 5 0 R ' : ''}>>\n`;
  document += `startxref\n${xref}\n%%EOF\n`;
  if (review) {
    const replacement = appendObject(4, stream(drawing));
    const update = document.length;
    document += `xref\n4 1\n${row(replacement)}trailer\n<< /Size 6 /Root 1 0 R /Info 5 0 R /Prev ${xref} >>\n`;
    document += `startxref\n${update}\n%%EOF\nInternal distribution list: editorial review\n`;
  }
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
    description: 'An incremental save removes a production note, leaving its earlier stream and author on disk.',
    build: () => buildDocument(true),
  },
];
