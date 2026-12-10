import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { provisionalRulePack } from '../../src/core/default-pack.js';
import { rulesConfig } from '../../src/textlint/preset.js';

/**
 * Which rules start off, derived from the code rather than kept by hand.
 *
 * Two things turn a rule off by default: the preset's own `rulesConfig` (its candidate
 * generators), and the rule pack's `enabled` flag. `docs/configuration.md` names both lists, and
 * `docs/provisional-rules.md` says the preset turns off every rule in its candidate-only section.
 */
const DOCS = resolve(import.meta.dirname, '..', '..', 'docs');
const readDoc = (name: string): string => readFileSync(resolve(DOCS, name), 'utf8');

const presetOff = Object.entries(rulesConfig)
  .filter(([, on]) => on === false)
  .map(([id]) => id)
  .toSorted();
const packOff = provisionalRulePack.rules
  .filter((rule) => !rule.enabled)
  .map((rule) => rule.ruleId)
  .toSorted();

/** The backticked rule ids in the one sentence of `text` that starts with `opening`. */
function idsInSentence(text: string, opening: string): string[] {
  const start = text.indexOf(opening);
  expect(start).toBeGreaterThanOrEqual(0);
  const sentence = text.slice(start, text.indexOf('. ', start));
  return [...sentence.matchAll(/`([a-z-]+)`/gu)].map((m) => m[1] ?? '').toSorted();
}

describe('default-off rules in the docs', () => {
  it('the lists are not empty', () => {
    expect(presetOff.length).toBeGreaterThan(0);
    expect(packOff.length).toBeGreaterThan(0);
  });

  it('docs/configuration.md names the rules the preset turns off', () => {
    expect(idsInSentence(readDoc('configuration.md'), 'The preset turns off')).toEqual(presetOff);
  });

  it('docs/configuration.md names the rules the provisional pack turns off', () => {
    expect(idsInSentence(readDoc('configuration.md'), 'The provisional pack turns off')).toEqual(
      packOff,
    );
  });

  it('docs/provisional-rules.md: the candidate-only section holds exactly the preset-off rules', () => {
    const doc = readDoc('provisional-rules.md');
    const section = doc.slice(
      doc.indexOf('## Candidate-only rules'),
      doc.indexOf('## False positives observed on the corpus'),
    );
    expect(section).toContain('turns off every rule in this section');
    const headings = [...section.matchAll(/^### ([a-z-]+)$/gmu)].map((m) => m[1] ?? '').toSorted();
    expect(headings).toEqual(presetOff);
  });
});
