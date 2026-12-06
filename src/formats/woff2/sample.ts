import type { SampleFixture } from '../../core/types';

// Original three-glyph TrueType font built with FontTools. The outlines are
// .notdef, space and A. Keep the encoded stream so samples work synchronously.
const studyFont =
  'd09GMgABAAAAAAHcAAoAAAAABCgAAAGUAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' +
  'BmAAPApYYQE2AiQDDAsIAAQgBYNOBygbeAMgrgd4Q6yrCyMw2DgB8ehadXvf' +
  'qgasGUPE899f7Nz3/i6tFTbNYhhmeUCZBZpawgUef59nf+99cvsQOtwBjQxl' +
  'IbEFMcXlnSXvGUMj5OEGy4mZp9owy6Vd5GLDG7ipdkQCuRgFGvo99i2xtI/v' +
  'kQde4GntAI5o5i1HNT3iRrYt/ZL0izr/eVvQyAzwvgvY5dsxbzBofgB4pxZo' +
  'cFQJIdMCYPUIZJJoTnDn+Z0LAGjACgY4gBOAAShQg+YpiVHomcLI0lgaii2' +
  'x0Zd6lYe8wWJA4FON6PWLuAeAgMDjfOZYS/1p6hd+r8C5C9S1oJGAwK7tejo' +
  'AgSkCbW0MK4k4qUS4LklD4bdubgUQGgigcDQEoBnoEIBBL4YALBRlBGClU0M' +
  'hhgCCzcYUJamuUErCNUqL+UAZJn9xViQVLk+Wt2Ds2zP+SyvRwBY9irpoMk' +
  'B3VP6w6yRjCSYI/6couHRiqW5u34Elh7oTpxYu1Sytndox5S62OlFsiUqmr3' +
  'LIsZalI8c27dvjkBSTUJkt3YFEtbviAQA=';

function buildStudyFont(): Uint8Array {
  return Uint8Array.from(atob(studyFont), char => char.charCodeAt(0));
}

export const woff2Samples: SampleFixture[] = [
  {
    id: 'study-font',
    name: 'ByteScope Study Regular',
    fileName: 'study-regular.woff2',
    description: 'A three-glyph TrueType font with ten tables and a single Brotli stream.',
    build: buildStudyFont,
  },
  {
    id: 'overlapping-private-data',
    name: 'Overlapping private data',
    fileName: 'study-overlap.woff2',
    description: 'A forged private-data pointer claims 16 bytes at the end of the Brotli stream.',
    build: () => {
      const bytes = buildStudyFont();
      const header = new DataView(bytes.buffer);
      header.setUint32(40, 456);
      header.setUint32(44, 16);
      return bytes;
    },
  },
];
