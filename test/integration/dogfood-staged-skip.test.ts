import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';

/**
 * Pins what README.md, AGENTS.md and `vite.config.ts`'s `staged` block say about the pre-commit
 * ratchet: with no current `dist/`, `check-dogfood-lint.mjs --files` warns and exits 0 instead of
 * blocking the commit. The script finds its root from its own location, so it runs here from a
 * copy inside a scratch git repository that has `src/` but no `dist/`.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function scratchRepository(): string {
  const root = mkdtempSync(join(tmpdir(), 'dogfood-staged-'));
  roots.push(root);
  mkdirSync(join(root, 'scripts', 'ci'), { recursive: true });
  copyFileSync(
    join(ROOT, 'scripts', 'ci', 'check-dogfood-lint.mjs'),
    join(root, 'scripts', 'ci', 'check-dogfood-lint.mjs'),
  );
  symlinkSync(join(ROOT, 'node_modules'), join(root, 'node_modules'), 'dir');
  mkdirSync(join(root, 'src'));
  writeFileSync(join(root, 'src', 'a.ts'), '');
  writeFileSync(join(root, 'README.md'), 'Utilise the the tool.\n');
  const git = (...args: string[]) =>
    expect(spawnSync('git', args, { cwd: root, encoding: 'utf8' }).status).toBe(0);
  git('init', '-q', '.');
  git('add', 'README.md');
  return root;
}

describe('the pre-commit ratchet with no current dist/', () => {
  it('warns and exits 0 instead of blocking the commit', () => {
    const root = scratchRepository();
    const run = spawnSync(
      process.execPath,
      ['scripts/ci/check-dogfood-lint.mjs', '--files', 'README.md'],
      { cwd: root, encoding: 'utf8' },
    );
    expect(run.status).toBe(0);
    expect(run.stderr).toContain('dogfood lint skipped for staged Markdown: dist/ is missing');
  });

  it('still refuses to run the whole-corpus check, which CI uses, without dist/', () => {
    const root = scratchRepository();
    const run = spawnSync(process.execPath, ['scripts/ci/check-dogfood-lint.mjs'], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(run.status).toBe(2);
    expect(run.stderr).toContain("Run 'vp pack' first.");
  });
});
