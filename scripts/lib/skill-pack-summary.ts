import { z } from 'zod';
import { provisionalRulePack } from '../../src/core/default-pack.js';
import { findDeterministicRule } from '../../src/deterministic/index.js';
import type { RulePack } from '../../src/core/types.js';

/**
 * Render the rule-pack data that the `ste-ai-companion` skill teaches.
 *
 * The skill tells an agent the limits and the word replacements of the bundled pack. Typed by hand,
 * those values go stale the next time the pack changes, and the skill then teaches a limit that the
 * linter no longer applies. So they are rendered here: run `npx tsx scripts/write-skill-pack-summary.ts`
 * to write them, and `test/architecture/skill-pack-summary.test.ts` fails when a committed file and
 * this renderer disagree.
 */

export const SKILL_BEGIN =
  '<!-- BEGIN GENERATED: ste-ai rule pack summary. Do not edit by hand. -->';
export const SKILL_END = '<!-- END GENERATED -->';

const code = (s: string): string => `\`${s}\``;
const alt = (xs: readonly string[]): string =>
  xs.length === 0 ? 'rewrite the sentence' : xs.map(code).join(' or ');

/** The default comma limit of `punctuation-constraints`. The pack does not carry it. */
function defaultMaxCommas(): number {
  const rule = findDeterministicRule('punctuation-constraints');
  if (rule === undefined) throw new Error('punctuation-constraints is not a registered rule');
  return z.object({ maxCommas: z.number() }).parse(rule.optionsSchema.parse({})).maxCommas;
}

/** Each group of unapproved terms that share the same alternatives, in pack order. */
function replacementGroups(pack: RulePack): string[] {
  const groups = new Map<string, string[]>();
  for (const entry of pack.dictionary.unapproved) {
    if (entry.alternatives.length === 0) continue;
    const key = entry.alternatives.map(code).join(' or ');
    groups.set(key, [...(groups.get(key) ?? []), code(entry.term)]);
  }
  return [...groups].map(([alternatives, terms]) => `${terms.join(', ')}: ${alternatives}.`);
}

/** The text between `SKILL_BEGIN` and `SKILL_END` in `SKILL.md`. */
export function renderSkillBlock(pack: RulePack = provisionalRulePack): string {
  const { limits } = pack;
  return [
    '',
    '',
    `- The linter scores a sentence for grade level only when it has ${limits.sentenceReadabilityFloorWords} words or more. Keep every sentence below this length. Split a sentence that reaches it.`,
    `- The grade limit is ${limits.proceduralMaxGradeLevel} for an instruction and ${limits.descriptiveMaxGradeLevel} for a description.`,
    `- A sentence can have ${defaultMaxCommas()} commas at most.`,
    `- A numbered step can have ${limits.maxSentencesPerProceduralStep} sentence at most.`,
    '',
    'Use the word on the right in place of the word on the left:',
    '',
    replacementGroups(pack).join(' '),
    '',
    '[The full word list](references/word-list.md) has every word and phrase in the pack. Read it when you are not sure about a formal word or a long phrase.',
    '',
    '',
  ].join('\n');
}

/** Replace the generated block of a `SKILL.md` text with the rendered block. */
export function withRenderedSkillBlock(
  markdown: string,
  pack: RulePack = provisionalRulePack,
): string {
  const start = markdown.indexOf(SKILL_BEGIN);
  const end = markdown.indexOf(SKILL_END);
  if (start === -1 || end < start)
    throw new Error('SKILL.md is missing the generated-block markers');
  return (
    markdown.slice(0, start + SKILL_BEGIN.length) + renderSkillBlock(pack) + markdown.slice(end)
  );
}

/** The whole of `references/word-list.md`. */
export function renderWordList(pack: RulePack = provisionalRulePack): string {
  return [
    '# Word list',
    '',
    '<!-- GENERATED from the bundled rule pack. Do not edit by hand. -->',
    '',
    `This file lists every entry of the \`${pack.metadata.id}\` rule pack, version \`${pack.metadata.version}\`. The pack is provisional. It is not the ASD-STE100 dictionary.`,
    '',
    '## Words and phrases to replace',
    '',
    '| Do not write | Write |',
    '| --- | --- |',
    ...[...pack.dictionary.unapproved]
      .toSorted((a, b) => a.term.localeCompare(b.term))
      .map((e) => `| ${code(e.term)} | ${alt(e.alternatives)} |`),
    '',
    '## Preferred spellings',
    '',
    '| Do not write | Write |',
    '| --- | --- |',
    ...pack.dictionary.preferred.map((e) => `| ${code(e.from)} | ${code(e.to)} |`),
    '',
    '## Contractions',
    '',
    '| Do not write | Write |',
    '| --- | --- |',
    ...pack.contractions.map((e) => `| ${code(e.from)} | ${code(e.to)} |`),
    '',
  ].join('\n');
}
