import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
// @ts-expect-error untyped ESM CLI module
import { deduplicateQueue, parseArgs, runWorker } from '../../../scripts/swarm.mjs';

describe('ISS-5 (SM-7): Swarm orchestrator state machine guards', () => {
  it('deduplicates repeated --formats slugs to prevent concurrent same-worktree collisions', () => {
    const args = parseArgs(['--formats', 'png,mp4,png,zip,mp4', '--concurrency', '4']);
    expect(args.formats).toEqual(['png', 'mp4', 'zip']);

    const deduped = deduplicateQueue([
      { slug: 'png' },
      { slug: 'mp4' },
      { slug: 'png' },
    ]);
    expect(deduped.map((x: { slug: string }) => x.slug)).toEqual(['png', 'mp4']);
  });

  it('handles spawn ENOENT errors cleanly via single-settlement without unhandled crashes', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bytescope-swarm-test-'));
    try {
      const res = await runWorker(
        { slug: 'fake', name: 'Fake', extensions: ['fk'], magic: 'FK', focus: 'test' },
        'gpt-6.2-astra',
        'low',
        false,
        {
          codexBin: path.join(tmpDir, 'does-not-exist-codex'),
          worktreesDir: tmpDir,
          skipWorktree: true,
        },
      );
      expect(res.ok).toBe(false);
      expect(res.slug).toBe('fake');
      expect(res.reason).toMatch(/ENOENT|spawn/i);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
