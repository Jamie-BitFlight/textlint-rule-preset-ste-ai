import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { TextlintKernelDescriptor } from '@textlint/kernel';
import { createLinter } from 'textlint';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps `.textlintignore` in step with the pstack skills that `skills-lock.json` records.
 *
 * Those skills are third-party text installed by `npx skills add`. They are out of scope for the
 * dogfood lint, like the licensed fixtures. Every Markdown file this repository authors under
 * `.claude/` must stay in scope. The checks ask textlint's own ignore matcher, so a broad pattern
 * such as `.claude/**` fails here, not only a missing or extra per-skill entry.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');

function lockedSkills(): string[] {
  const parsed: unknown = JSON.parse(readFileSync(resolve(ROOT, 'skills-lock.json'), 'utf8'));
  if (typeof parsed !== 'object' || parsed === null || !('skills' in parsed)) {
    throw new Error('skills-lock.json has no skills object');
  }
  const { skills } = parsed;
  if (typeof skills !== 'object' || skills === null) throw new Error('skills is not an object');
  return Object.keys(skills).toSorted();
}

const PSTACK_AGENTS = new Set([
  '.claude/agents/poteto-agent.md',
  '.claude/agents/comment-sicko.md',
]);

function isPstackAgent(file: string): boolean {
  return PSTACK_AGENTS.has(file);
}

/** Tracked Markdown under `.claude/`, split into installed-skill files and authored files. */
function claudeMarkdown(): { installed: string[]; authored: string[] } {
  const locked = new Set(lockedSkills());
  const files = execFileSync('git', ['ls-files', '--', '.claude/*.md', '.claude/**/*.md'], {
    cwd: ROOT,
    encoding: 'utf8',
  })
    .split('\n')
    .filter(Boolean);
  const isInstalled = (file: string): boolean => {
    const skill = /^\.claude\/skills\/([^/]+)\//.exec(file)?.[1];
    return skill !== undefined && locked.has(skill);
  };
  return {
    installed: files.filter((file) => isInstalled(file) || isPstackAgent(file)),
    authored: files.filter((file) => !isInstalled(file) && !isPstackAgent(file)),
  };
}

async function statuses(files: string[], ignoreFilePath: string): Promise<Map<string, string>> {
  const linter = createLinter({
    descriptor: new TextlintKernelDescriptor({ rules: [], plugins: [], filterRules: [] }),
    ignoreFilePath,
    cwd: ROOT,
  });
  const result = new Map<string, string>();
  for (const file of files) {
    result.set(file, (await linter.scanFilePath(resolve(ROOT, file))).status);
  }
  return result;
}

function withStatus(map: Map<string, string>, status: string): string[] {
  return [...map].filter(([, value]) => value === status).map(([file]) => file);
}

describe('installed skills and .textlintignore', () => {
  it('has an installed skill and an authored skill to check', () => {
    const { installed, authored } = claudeMarkdown();
    expect(installed.length).toBeGreaterThan(0);
    expect(authored).toContain('.claude/skills/ste-ai-prose-style/SKILL.md');
  });

  it('ignores every file of every installed skill and pstack agent', async () => {
    const { installed } = claudeMarkdown();
    const result = await statuses(installed, resolve(ROOT, '.textlintignore'));
    expect(withStatus(result, 'ok')).toEqual([]);
  });

  it('keeps every authored Markdown file under .claude in lint scope', async () => {
    const { authored } = claudeMarkdown();
    const result = await statuses(authored, resolve(ROOT, '.textlintignore'));
    expect(withStatus(result, 'ignored')).toEqual([]);
  });

  it('would catch a broad exclusion that swallows authored skills', async () => {
    const { authored } = claudeMarkdown();
    const broad = join(mkdtempSync(join(tmpdir(), 'ste-ai-ignore-')), '.textlintignore');
    writeFileSync(broad, `${readFileSync(resolve(ROOT, '.textlintignore'), 'utf8')}\n.claude/**\n`);
    const result = await statuses(authored, broad);
    expect(withStatus(result, 'ignored')).toContain('.claude/skills/ste-ai-prose-style/SKILL.md');
  });
});
