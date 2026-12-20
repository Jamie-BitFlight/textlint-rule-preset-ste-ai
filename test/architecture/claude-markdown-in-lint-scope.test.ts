import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TextlintKernelDescriptor } from '@textlint/kernel';
import { createLinter } from 'textlint';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps every tracked Markdown file under `.claude/` in the dogfood lint scope.
 *
 * This repository authors all of that Markdown, so `.textlintignore` must not exclude it. The
 * checks ask textlint's own ignore matcher, so a broad pattern such as `.claude/**` fails here.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');

function claudeMarkdown(): string[] {
  return execFileSync('git', ['ls-files', '--', '.claude/*.md', '.claude/**/*.md'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
}

async function ignored(files: string[], ignoreFilePath: string): Promise<string[]> {
  const linter = createLinter({
    descriptor: new TextlintKernelDescriptor({ rules: [], plugins: [], filterRules: [] }),
    ignoreFilePath,
    cwd: ROOT,
  });
  const result: string[] = [];
  for (const file of files) {
    if ((await linter.scanFilePath(resolve(ROOT, file))).status === 'ignored') result.push(file);
  }
  return result;
}

describe('Markdown under .claude and .textlintignore', () => {
  it('has authored Markdown under .claude to check', () => {
    expect(claudeMarkdown()).toContain('.claude/skills/ste-ai-prose-style/SKILL.md');
  });

  it('keeps every Markdown file under .claude in lint scope', async () => {
    expect(await ignored(claudeMarkdown(), resolve(ROOT, '.textlintignore'))).toEqual([]);
  });

  it('would catch a broad exclusion that swallows authored skills', async () => {
    const broad = join(mkdtempSync(join(tmpdir(), 'ste-ai-ignore-')), '.textlintignore');
    writeFileSync(broad, `${readFileSync(resolve(ROOT, '.textlintignore'), 'utf8')}\n.claude/**\n`);
    expect(await ignored(claudeMarkdown(), broad)).toContain(
      '.claude/skills/ste-ai-prose-style/SKILL.md',
    );
  });
});
