import type { SampleFixture } from '../../core/types';

// All names and descriptors in this fixture use the ASCII subset of modified UTF-8.
function utf8(text: string): number[] {
  return [1, 0, text.length, ...Array.from(text, ch => ch.charCodeAt(0))];
}

function buildAnswer(): Uint8Array {
  return Uint8Array.from([
    0xca, 0xfe, 0xba, 0xbe, 0, 0, 0, 61, 0, 13,
    ...utf8('Answer'), 7, 0, 1,
    ...utf8('java/lang/Object'), 7, 0, 3,
    ...utf8('VALUE'), ...utf8('I'), ...utf8('ConstantValue'),
    3, 0, 0, 0, 42,
    ...utf8('answer'), ...utf8('()I'), ...utf8('Code'), ...utf8('SourceFile'),
    0, 0x31, 0, 2, 0, 4, 0, 0, // public final class Answer extends Object
    0, 1, 0, 0x19, 0, 5, 0, 6, 0, 1, // public static final int VALUE
    0, 7, 0, 0, 0, 2, 0, 8, // ConstantValue #8
    0, 1, 0, 9, 0, 9, 0, 10, 0, 1, // public static int answer()
    0, 11, 0, 0, 0, 15, // Code attribute
    0, 1, 0, 0, 0, 0, 0, 3, 0x10, 42, 0xac, // bipush 42, ireturn
    0, 0, 0, 0, // no exception handlers or nested attributes
    0, 1, 0, 12, 0, 0, 0, 2, 0, 1, // SourceFile references the source name "Answer"
  ]);
}

function buildWithOverlay(): Uint8Array {
  const original = buildAnswer();
  const overlay = new TextEncoder().encode('build-agent=ci-07\nworkspace=/build/answer\n');
  const bytes = new Uint8Array(original.length + overlay.length);
  bytes.set(original);
  bytes.set(overlay, original.length);
  return bytes;
}

export const classSamples: SampleFixture[] = [
  {
    id: 'answer', name: 'Answer.class', fileName: 'Answer.class',
    description: 'Java 17 class with a constant field and a static method returning 42.',
    build: buildAnswer,
  },
  {
    id: 'build-overlay', name: 'Build metadata overlay', fileName: 'Answer-overlay.class',
    description: 'A complete class followed by stray CI metadata after its final attribute.',
    build: buildWithOverlay,
  },
];
