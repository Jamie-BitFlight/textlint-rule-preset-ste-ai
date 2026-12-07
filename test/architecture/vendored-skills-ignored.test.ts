import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Keeps `.textlintignore`'s vendored-skill entries in step with `skills-lock.json`.
 *
 * The pstack skills under `.claude/skills/` are third-party text, installed by `npx skills add`
 * and recorded in `skills-lock.json`. They are out of scope for the dogfood lint, like the
 * licensed fixtures. Every skill this repository authors must stay in scope. A skill that is
 * added or removed by the skills CLI without a matching `.textlintignore` edit fails here.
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

function ignoredSkillDirs(): string[] {
  return readFileSync(resolve(ROOT, '.textlintignore'), 'utf8')
    .split('\n')
    .map((line) => /^\.claude\/skills\/([^/]+)\/\*\*$/.exec(line.trim())?.[1])
    .filter((name): name is string => name !== undefined)
    .toSorted();
}

describe('vendored skills and .textlintignore', () => {
  it('ignores exactly the skills that skills-lock.json records', () => {
    expect(ignoredSkillDirs()).toEqual(lockedSkills());
  });

  it('keeps every repository-authored skill in lint scope', () => {
    const locked = new Set(lockedSkills());
    const authored = readdirSync(resolve(ROOT, '.claude/skills'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !locked.has(entry.name))
      .map((entry) => entry.name);
    expect(authored).toContain('ste-ai-prose-style');
    for (const name of authored) expect(ignoredSkillDirs()).not.toContain(name);
  });
});
