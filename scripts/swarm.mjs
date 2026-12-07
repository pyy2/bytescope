#!/usr/bin/env node
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const BACKLOG = JSON.parse(fs.readFileSync(path.join(__dirname, 'formats-backlog.json'), 'utf8'));
const WORKTREES_DIR = path.join(ROOT, '.worktrees');
const CODEX_BIN = path.join(ROOT, 'node_modules', '.bin', 'codex');

function getBuiltSlugs() {
  const formatsDir = path.join(ROOT, 'src', 'formats');
  if (!fs.existsSync(formatsDir)) return new Set();
  const entries = fs.readdirSync(formatsDir, { withFileTypes: true });
  return new Set(
    entries
      .filter((e) => e.isDirectory() && fs.existsSync(path.join(formatsDir, e.name, 'index.ts')))
      .map((e) => e.name),
  );
}

const activeChildren = new Set();

function cleanupActiveChildren() {
  for (const child of activeChildren) {
    try {
      child.kill('SIGTERM');
    } catch {
      // Ignore already-exited children
    }
  }
  activeChildren.clear();
}

export function parseArgs(argv) {
  const args = { list: false, wave: null, formats: null, concurrency: 4, model: 'gpt-6.2-astra', effort: 'xhigh', upgrade: false, merge: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--list') args.list = true;
    else if (a === '--wave') args.wave = Number(argv[++i]);
    else if (a === '--formats') {
      args.formats = [...new Set(argv[++i].split(',').map((s) => s.trim()).filter(Boolean))];
    }
    else if (a === '--concurrency') args.concurrency = Math.max(1, Number(argv[++i]) || 4);
    else if (a === '--model') args.model = argv[++i];
    else if (a === '--effort') args.effort = argv[++i];
    else if (a === '--upgrade') args.upgrade = true;
    else if (a === '--no-merge') args.merge = false;
  }
  return args;
}

export function deduplicateQueue(queue) {
  const seen = new Set();
  const out = [];
  for (const item of queue) {
    if (seen.has(item.slug)) continue;
    seen.add(item.slug);
    out.push(item);
  }
  return out;
}

export function validatePreflight(rootDir, merge) {
  if (!merge) return;
  const branch = execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
    cwd: rootDir,
    encoding: 'utf8',
  }).trim();
  if (branch !== 'main') {
    throw new Error(`Preflight failed: expected root repo on branch "main" for --merge, found "${branch}".`);
  }
}

function printList() {
  const built = getBuiltSlugs();
  console.log(`\nByteScope Format Registry — ${built.size} built, ${BACKLOG.length} in backlog\n`);
  console.log(`Built-in / Completed: ${[...built].sort().join(', ') || '(none)'}\n`);
  for (const wave of [1, 2, 3, 4, 5, 6, 7]) {
    const items = BACKLOG.filter((f) => f.wave === wave);
    console.log(`Wave ${wave}:`);
    for (const item of items) {
      const status = built.has(item.slug) ? '[DONE]' : '[TODO]';
      console.log(`  ${status} ${item.slug.padEnd(10)} ${item.name.padEnd(20)} (${item.extensions.join(', ')})`);
    }
    console.log('');
  }
}

function buildPrompt(spec, upgrade = false) {
  const lead = upgrade
    ? `Upgrade and substantially deepen the existing "${spec.name}" (${spec.slug}) plugin in src/formats/${spec.slug}/ into a flagship 400-700 line implementation: expand binary field decoding, add richer interactive SVG/visual diagrams in Lens.tsx (not simple text cards), add deeper forensic diagnostics, and expand __tests__/parser.test.ts while keeping all exports compatible with FormatPlugin.`
    : `Implement the "${spec.name}" (${spec.slug}) format plugin for ByteScope in src/formats/${spec.slug}/.`;
  return [
    lead,
    `Read AGENTS.md and src/formats/wasm/ as a reference before writing code.`,
    `Requirements:`,
    `- Strictly create/edit files ONLY inside src/formats/${spec.slug}/ (index.ts, parser.ts, Lens.tsx, sample.ts, __tests__/parser.test.ts).`,
    `- Do NOT run git add or git commit; leave your files in src/formats/${spec.slug}/ uncommitted so the harness can verify and commit them.`,
    `- Magic / extensions: ${spec.magic} | extensions: ${spec.extensions.join(', ')}.`,
    `- Focus areas & visual lens: ${spec.focus}.`,
    `- Make detect(bytes, fileName) strict: if your format has no fixed magic bytes (e.g., dns, bson, msgpack, cbor, protobuf, safetensors), validate framing carefully and avoid matching known magic headers (PNG, SQLite, WASM, PDF, ZIP, ELF) when fileName does not match your extensions.`,
    `- Write clean, readable multi-line TypeScript/TSX (do not minify onto single lines) with a rich, interactive SVG/visual Lens.`,
    `- Include at least 2 SampleFixture builders (1 clean canonical specimen + 1 forensic/corrupt/bloated edge-case specimen).`,
    `- Run "./node_modules/.bin/vitest run src/formats/${spec.slug}" and "./node_modules/.bin/tsc --noEmit" and ensure both pass with 0 errors before finishing.`,
  ].join('\n');
}

export function runWorker(spec, model, effort, upgrade, opts = {}) {
  return new Promise((resolve) => {
    const codexBin = opts.codexBin ?? CODEX_BIN;
    const worktreesDir = opts.worktreesDir ?? WORKTREES_DIR;
    const wtPath = path.join(worktreesDir, spec.slug);
    const branch = `feat/format-${spec.slug}`;
    const summaryFile = path.join(worktreesDir, `${spec.slug}.summary.txt`);
    const logFile = path.join(worktreesDir, `${spec.slug}.log`);
    const startedAt = Date.now();
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };

    fs.mkdirSync(worktreesDir, { recursive: true });
    if (!opts.skipWorktree) {
      if (fs.existsSync(wtPath)) {
        execFileSync('git', ['worktree', 'remove', '--force', wtPath], { cwd: ROOT, stdio: 'ignore' });
      }
      execFileSync('git', ['worktree', 'add', '-B', branch, wtPath, 'main'], { cwd: ROOT, stdio: 'pipe' });

      const wtNodeModules = path.join(wtPath, 'node_modules');
      if (!fs.existsSync(wtNodeModules)) {
        fs.symlinkSync(path.join(ROOT, 'node_modules'), wtNodeModules, 'dir');
      }
    }

    const viteTempDir = path.join(ROOT, 'node_modules', '.vite-temp');
    fs.mkdirSync(viteTempDir, { recursive: true });

    const codexArgs = [
      'exec',
      '--ignore-user-config',
      '-C',
      wtPath,
      '--add-dir',
      path.join(ROOT, '.git'),
      '--add-dir',
      viteTempDir,
      '-s',
      'workspace-write',
      '-c',
      `model_reasoning_effort="${effort}"`,
      '--ephemeral',
      '-o',
      summaryFile,
    ];
    const existsAlready = fs.existsSync(path.join(wtPath, 'src', 'formats', spec.slug, 'index.ts'));
    if (model) codexArgs.push('-m', model);
    codexArgs.push(buildPrompt(spec, Boolean(upgrade && existsAlready)));

    console.log(`[start] ${spec.slug} -> ${branch} (log: .worktrees/${spec.slug}.log)`);
    const logStream = fs.createWriteStream(logFile);
    const child = spawn(codexBin, codexArgs, { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
    activeChildren.add(child);
    let stderrTail = '';
    child.stdout.pipe(logStream, { end: false });
    child.stderr.on('data', (d) => {
      const s = d.toString();
      if (!logStream.writableEnded) logStream.write(s);
      stderrTail = (stderrTail + s).slice(-1000);
    });

    child.on('error', (err) => {
      activeChildren.delete(child);
      if (!logStream.writableEnded) logStream.end();
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      console.error(`[fail]  ${spec.slug} (${elapsedSec}s, spawn error: ${err.message})`);
      finish({ slug: spec.slug, ok: false, reason: err.message });
    });

    child.on('close', (code) => {
      activeChildren.delete(child);
      if (!logStream.writableEnded) logStream.end();
      if (settled) return;
      const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(1);
      if (code !== 0) {
        console.error(`[fail]  ${spec.slug} (${elapsedSec}s, codex exit ${code})`);
        return finish({ slug: spec.slug, ok: false, reason: stderrTail || `exit ${code}` });
      }

      try {
        const modifiedTracked = execFileSync('git', ['diff', '--name-only', 'HEAD'], {
          cwd: wtPath,
          encoding: 'utf8',
        })
          .trim()
          .split('\n')
          .filter(Boolean);

        const initialStatus = execFileSync('git', ['status', '--porcelain', '-uall'], {
          cwd: wtPath,
          encoding: 'utf8',
        }).replace(/[\r\n]+$/, '');
        const untrackedOutside = initialStatus
          .split('\n')
          .filter((l) => l.startsWith('?? '))
          .map((l) => l.slice(3).trim())
          .filter((f) => !f.startsWith(`src/formats/${spec.slug}/`));

        if (
          untrackedOutside.length > 0 &&
          modifiedTracked.every((f) => f.startsWith(`src/formats/${spec.slug}/`)) &&
          fs.existsSync(path.join(wtPath, 'src', 'formats', spec.slug, 'index.ts'))
        ) {
          for (const f of untrackedOutside) {
            fs.rmSync(path.join(wtPath, f), { recursive: true, force: true });
          }
        }

        const statusOut = execFileSync('git', ['status', '--porcelain', '-uall'], {
          cwd: wtPath,
          encoding: 'utf8',
        }).replace(/[\r\n]+$/, '');
        const uncommitted = statusOut
          .split('\n')
          .filter(Boolean)
          .map((line) => line.slice(3).trim());

        const committedOut = execFileSync('git', ['diff', '--name-only', 'main...HEAD'], {
          cwd: wtPath,
          encoding: 'utf8',
        }).trim();
        const committed = committedOut.split('\n').filter(Boolean);

        const allTouched = [...new Set([...uncommitted, ...committed])];
        const illegal = allTouched.filter((f) => !f.startsWith(`src/formats/${spec.slug}/`));
        if (allTouched.length === 0 || illegal.length > 0) {
          throw new Error(`Isolation check failed. Touched: ${allTouched.join(', ') || '(none)'}`);
        }

        const vitestBin = path.join(wtPath, 'node_modules', '.bin', 'vitest');
        const tscBin = path.join(wtPath, 'node_modules', '.bin', 'tsc');
        execFileSync(vitestBin, ['run', `src/formats/${spec.slug}`], { cwd: wtPath, stdio: 'pipe' });
        execFileSync(tscBin, ['--noEmit'], { cwd: wtPath, stdio: 'pipe' });

        if (uncommitted.length > 0) {
          execFileSync('git', ['add', `src/formats/${spec.slug}`], { cwd: wtPath, stdio: 'pipe' });
          execFileSync(
            'git',
            ['commit', '-m', `feat(${spec.slug}): add ${spec.name} binary dissector and visual lens`],
            { cwd: wtPath, stdio: 'pipe' },
          );
        }

        console.log(`[pass]  ${spec.slug} (${elapsedSec}s, ${allTouched.length} files verified & committed on ${branch})`);
        finish({ slug: spec.slug, branch, wtPath, ok: true, elapsedSec });
      } catch (err) {
        console.error(`[fail]  ${spec.slug} (${elapsedSec}s): ${err.message}`);
        finish({ slug: spec.slug, ok: false, reason: err.message });
      }
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.list || (!args.wave && !args.formats)) {
    printList();
    return;
  }

  const built = getBuiltSlugs();
  let queue = [];
  if (args.formats) {
    queue = args.formats.map((slug) => {
      const found = BACKLOG.find((f) => f.slug === slug);
      if (!found) throw new Error(`Unknown format slug "${slug}" in formats-backlog.json`);
      return found;
    });
  } else if (args.wave) {
    queue = BACKLOG.filter((f) => f.wave === args.wave && !built.has(f.slug));
  }

  queue = deduplicateQueue(queue);

  if (queue.length === 0) {
    console.log('Nothing to run — all selected formats are already built.');
    return;
  }

  validatePreflight(ROOT, args.merge);

  const onSignal = (sig) => {
    console.error(`\nReceived ${sig} — terminating ${activeChildren.size} active worker(s)...`);
    cleanupActiveChildren();
    process.exit(130);
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  console.log(`Launching ${queue.length} Codex worktree worker(s) (concurrency=${args.concurrency})...`);
  const results = [];
  const running = new Set();

  for (const spec of queue) {
    const p = runWorker(spec, args.model, args.effort, args.upgrade).then((res) => {
      running.delete(p);
      results.push(res);
    });
    running.add(p);
    if (running.size >= args.concurrency) {
      await Promise.race(running);
    }
  }
  await Promise.all(running);

  const passed = results.filter((r) => r.ok);
  const failed = results.filter((r) => !r.ok);

  if (args.merge && passed.length > 0) {
    console.log(`\nMerging ${passed.length} verified branch(es) into main...`);
    for (const r of passed) {
      execFileSync('git', ['merge', '--no-edit', r.branch], { cwd: ROOT, stdio: 'inherit' });
      execFileSync('git', ['worktree', 'remove', '--force', r.wtPath], { cwd: ROOT, stdio: 'ignore' });
    }
  }

  console.log(`\nSwarm complete: ${passed.length} passed, ${failed.length} failed.`);
  if (failed.length > 0) {
    for (const f of failed) {
      console.error(`  - ${f.slug}: ${f.reason}`);
    }
    process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((err) => {
    cleanupActiveChildren();
    console.error(err);
    process.exit(1);
  });
}
