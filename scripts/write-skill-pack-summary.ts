/**
 * Write the rule-pack data of the `ste-ai-companion` skill: the generated block in `SKILL.md` and
 * the whole of `references/word-list.md`.
 *
 * Usage: npx tsx scripts/write-skill-pack-summary.ts
 *
 * `test/architecture/skill-pack-summary.test.ts` fails when a committed file and the renderer in
 * `scripts/lib/skill-pack-summary.ts` disagree.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderWordList, withRenderedSkillBlock } from './lib/skill-pack-summary.js';

const SKILL_DIR = resolve(import.meta.dirname, '..', '.claude', 'skills', 'ste-ai-companion');
const SKILL = resolve(SKILL_DIR, 'SKILL.md');
const WORD_LIST = resolve(SKILL_DIR, 'references', 'word-list.md');

for (const [path, render] of [
  [SKILL, (before: string) => withRenderedSkillBlock(before)],
  [WORD_LIST, () => renderWordList()],
] as const) {
  const before = readFileSync(path, 'utf8');
  const after = render(before);
  if (before === after) console.log(`${path} is already up to date.`);
  else {
    writeFileSync(path, after);
    console.log(`Rewrote ${path}.`);
  }
}
