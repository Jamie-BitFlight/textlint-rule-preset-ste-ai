import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { main } from '../../src/cli/main.js';
import { clearSharedConfigCache } from '../../src/textlint/shared-config.js';

/**
 * Pins the Husky recipe that README.md and docs/pre-commit-hooks.md document: one command,
 * `npx --yes textlint-rule-preset-ste-ai lint --staged --fail-on-review`. The docs say it lints what
 * `git commit` records, under the configuration a bare `ste-ai lint` sees from the repository root,
 * and with the CLI's own exit codes. These tests run `ste-ai lint --staged` in-process, in a
 * temporary git repository, to hold each of those claims. `scripts/ci/check-husky-recipe.sh` runs
 * the same command through `sh -e`, as Husky does.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');
const HOOK_COMMAND = 'npx --yes textlint-rule-preset-ste-ai lint --staged --fail-on-review';

describe('the documented Husky recipe', () => {
  it.each(['README.md', 'docs/pre-commit-hooks.md'])('%s shows the one --staged command', (doc) => {
    const text = readFileSync(resolve(ROOT, doc), 'utf8');
    expect(text).toContain(`# .husky/pre-commit\n${HOOK_COMMAND}\n`);
    // The scratch-copy recipe this command replaced must not linger beside it.
    expect(text).not.toContain('checkout-index');
  });
});

/** Runs `ste-ai lint --staged --fail-on-review` in-process, from the current directory. */
async function lintStaged(
  ...flags: string[]
): Promise<{ code: number; stdout: string; stderr: string }> {
  clearSharedConfigCache();
  const stdout = vi.spyOn(process.stdout, 'write').mockReturnValue(true);
  const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
  const argv = process.argv;
  process.argv = ['node', 'ste-ai', 'lint', '--staged', '--fail-on-review', ...flags];
  try {
    const code = await main();
    const text = (spy: typeof stdout): string => spy.mock.calls.map((c) => String(c[0])).join('');
    return { code, stdout: text(stdout), stderr: text(stderr) };
  } finally {
    process.argv = argv;
    stdout.mockRestore();
    stderr.mockRestore();
  }
}

describe('ste-ai lint --staged', () => {
  const originalCwd = process.cwd();
  const originalEnv = process.env['STE_AI_CONFIG'];
  let repo: string;

  function git(...args: string[]): void {
    execFileSync('git', args, { cwd: repo, stdio: 'ignore' });
  }

  function write(path: string, text: string): void {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text, 'utf8');
  }

  function stage(path: string, text: string): void {
    write(path, text);
    git('add', '--', path);
  }

  beforeEach(() => {
    repo = mkdtempSync(join(tmpdir(), 'ste-ai-staged-'));
    git('init', '-q', '.');
    git('config', 'user.email', 'ci@example.invalid');
    git('config', 'user.name', 'ci');
    git('config', 'commit.gpgsign', 'false');
    stage('seed.md', 'Seed.\n');
    git('commit', '-q', '-m', 'seed');
    delete process.env['STE_AI_CONFIG'];
    process.chdir(repo);
  });

  afterEach(() => {
    process.chdir(originalCwd);
    if (originalEnv === undefined) delete process.env['STE_AI_CONFIG'];
    else process.env['STE_AI_CONFIG'] = originalEnv;
    clearSharedConfigCache();
    rmSync(repo, { recursive: true, force: true });
  });

  it('passes a clean staged file under an unstaged violation', async () => {
    stage('doc.md', 'Use the tool.\n');
    write('doc.md', 'Utilise the the tool.\n');
    const { code, stdout } = await lintStaged();
    expect(stdout).toContain('no diagnostics');
    expect(code).toBe(0);
  });

  it('blocks a staged violation under a clean working tree, with exit 1', async () => {
    stage('doc.md', 'Utilise the tool.\n');
    write('doc.md', 'Use the tool.\n');
    const { code, stdout } = await lintStaged();
    expect(stdout).toContain('unapproved-vocabulary');
    expect(code).toBe(1);
  });

  it('applies an override, matched against the repository path, in both directions', async () => {
    write(
      '.ste-ai.json',
      JSON.stringify({
        overrides: [
          { files: ['docs/off/**'], rules: { 'unapproved-vocabulary': { enabled: false } } },
          { files: ['docs/on/**'], rules: { 'abbreviation-introduction': { enabled: true } } },
        ],
      }),
    );
    stage('docs/off/a.md', 'Utilise the tool.\n');
    expect((await lintStaged()).code).toBe(0);

    git('reset', '-q');
    stage('docs/on/a.md', 'Check the XQZ unit.\n');
    const on = await lintStaged();
    expect(on.stdout).toContain('docs/on/a.md');
    expect(on.stdout).toContain('abbreviation-introduction');
    expect(on.code).toBe(1);
  });

  it('loads a rule pack that the configuration names by a relative path', async () => {
    copyFileSync(join(ROOT, 'examples/rule-pack/acme-pack.json'), join(repo, 'acme-pack.json'));
    write('.ste-ai.jsonc', '{\n  // jsonc\n  "rulePack": "acme-pack.json"\n}\n');
    stage('pack.md', 'Actuate the valve.\n');
    const { code, stdout } = await lintStaged();
    expect(stdout).toContain('Use "open"');
    expect(code).toBe(1);
  });

  it('applies a relative, extensionless STE_AI_CONFIG that git does not track', async () => {
    write(
      '.ste-ai-config',
      JSON.stringify({ rules: { 'unapproved-vocabulary': { enabled: false } } }),
    );
    stage('doc.md', 'Utilise the tool.\n');
    expect((await lintStaged()).code).toBe(1);
    process.env['STE_AI_CONFIG'] = '.ste-ai-config';
    expect((await lintStaged()).code).toBe(0);
  });

  it('names a staged symlink on stderr and still lints a file staged beside it', async () => {
    stage('target.txt', 'Utilise the the tool.\n');
    git('commit', '-q', '-m', 'target');
    symlinkSync('target.txt', join(repo, 'link.md'));
    git('add', 'link.md');
    const alone = await lintStaged();
    expect(alone.stderr).toContain('Not linted, a symlink: link.md');
    expect(alone.code).toBe(0);

    stage('beside.md', 'Utilise the tool.\n');
    const beside = await lintStaged();
    expect(beside.stdout).toContain('beside.md');
    expect(beside.code).toBe(1);
  });

  it('exits 0 when no *.md or *.txt file is staged', async () => {
    stage('code.c', 'int x;\n');
    git('rm', '-q', '--cached', 'seed.md');
    expect((await lintStaged()).code).toBe(0);
  });

  it('exits 0 with no staged prose, before it reads a broken configuration', async () => {
    write('.ste-ai.json', '{ "rules": ');
    stage('code.c', 'int x;\n');
    git('rm', '-q', '--cached', 'seed.md');
    expect((await lintStaged()).code).toBe(0);
    // `--json` still prints its report, with no results, for a caller that parses stdout.
    const json = await lintStaged('--json');
    expect(json.code).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({ tool: 'ste-ai', results: [] });
    // Control: with prose staged, the same broken file is read. `main()` throws, and the `ste-ai`
    // entry point turns that into exit 2.
    stage('doc.md', 'Use the tool.\n');
    await expect(lintStaged()).rejects.toThrow(SyntaxError);
  });

  it('exits 3 for an error-level run notice', async () => {
    write(
      '.ste-ai.json',
      JSON.stringify({
        rules: { 'abbreviation-introduction': { enabled: true, minLength: 8, maxLength: 3 } },
      }),
    );
    stage('doc.md', 'Use the tool.\n');
    expect((await lintStaged()).code).toBe(3);
  });

  it('exits 2 when given a file argument, or outside a git repository', async () => {
    stage('doc.md', 'Use the tool.\n');
    const withFile = await lintStaged('doc.md');
    expect(withFile.stderr).toContain('takes no file arguments');
    expect(withFile.code).toBe(2);

    const outside = mkdtempSync(join(tmpdir(), 'ste-ai-no-git-'));
    process.chdir(outside);
    try {
      const notRepo = await lintStaged();
      expect(notRepo.stderr).toContain('could not read the git index');
      expect(notRepo.code).toBe(2);
    } finally {
      process.chdir(repo);
      rmSync(outside, { recursive: true, force: true });
    }
  });
});
