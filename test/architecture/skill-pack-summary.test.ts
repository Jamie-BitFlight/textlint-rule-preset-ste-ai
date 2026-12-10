import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { z } from 'zod';
import {
  SKILL_BEGIN,
  SKILL_END,
  renderSkillBlock,
  renderWordList,
} from '../../scripts/lib/skill-pack-summary.js';

/**
 * The `ste-ai-companion` skill teaches the limits and replacements of the bundled rule pack. This
 * test compares the committed skill files with the renderer byte for byte. A pack change without a
 * regenerated skill fails here, and so does a hand edit inside the generated text.
 */

const SKILL_DIR = resolve(import.meta.dirname, '..', '..', '.claude', 'skills', 'ste-ai-companion');
const REGENERATE = 'npx tsx scripts/write-skill-pack-summary.ts';

describe('ste-ai-companion skill pack data', () => {
  it('SKILL.md carries the rendered rule-pack block', () => {
    const markdown = readFileSync(resolve(SKILL_DIR, 'SKILL.md'), 'utf8');
    const start = markdown.indexOf(SKILL_BEGIN);
    const end = markdown.indexOf(SKILL_END);
    expect(start, `SKILL.md is missing ${SKILL_BEGIN}`).toBeGreaterThan(-1);
    expect(end, `SKILL.md is missing ${SKILL_END}`).toBeGreaterThan(start);
    expect(markdown.slice(start + SKILL_BEGIN.length, end), `Run ${REGENERATE}`).toBe(
      renderSkillBlock(),
    );
  });

  it('references/word-list.md is the rendered word list', () => {
    expect(
      readFileSync(resolve(SKILL_DIR, 'references', 'word-list.md'), 'utf8'),
      `Run ${REGENERATE}`,
    ).toBe(renderWordList());
  });

  it('says that no chat-reply hook is installed, while hooks.json has only the file-write hook', () => {
    // SKILL.md tells the agent which hooks run. If a chat-reply hook (for example `Stop`) is
    // registered, this fails until SKILL.md stops calling that hook planned.
    const hooks = z
      .object({ hooks: z.record(z.string(), z.unknown()) })
      .parse(
        JSON.parse(
          readFileSync(resolve(SKILL_DIR, '..', '..', '..', 'hooks', 'hooks.json'), 'utf8'),
        ),
      );
    expect(Object.keys(hooks.hooks)).toEqual(['PreToolUse']);
    expect(readFileSync(resolve(SKILL_DIR, 'SKILL.md'), 'utf8')).toContain(
      'A hook for chat replies is planned, but it is not installed yet.',
    );
  });

  it('renders a changed pack limit, so the test cannot pass on stale data', async () => {
    const { provisionalRulePack } = await import('../../src/core/default-pack.js');
    const changed = {
      ...provisionalRulePack,
      limits: { ...provisionalRulePack.limits, proceduralMaxGradeLevel: 99 },
    };
    expect(renderSkillBlock(changed)).toContain('The grade limit is 99 for an instruction');
    expect(renderSkillBlock(changed)).not.toBe(renderSkillBlock());
  });
});
