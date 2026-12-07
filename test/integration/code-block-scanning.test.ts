import { describe, expect, it } from 'vite-plus/test';
import { analyseTextDeterministic } from '../../src/analysis/analyse.js';
import { fenceLanguageIsScanned } from '../../src/core/protected-regions.js';

const DOC = [
  '# Guide',
  '',
  '````markdown',
  '# Example',
  '',
  'Utilise the valve.',
  '',
  '```sh',
  'utilise --now',
  '```',
  '````',
  '',
  '```sh',
  'utilise --now',
  '```',
  '',
].join('\n');

const vocabularyHits = (scanLanguages: readonly string[]): string[] => {
  const result = analyseTextDeterministic(DOC, {
    config: { codeBlocks: { scanLanguages: [...scanLanguages] } },
  });
  return result.diagnostics
    .filter((d) => d.ruleId.endsWith('unapproved-vocabulary'))
    .map((d) => DOC.slice(d.range.start, d.range.end));
};

describe('codeBlocks.scanLanguages', () => {
  it('reads no fenced code as prose by default', () => {
    expect(vocabularyHits([])).toEqual([]);
  });

  it('reads the body of a listed language as prose, and only that body', () => {
    // One hit: the prose line inside the `markdown` fence. The `sh` fence nested inside it and the
    // top-level `sh` fence stay protected.
    expect(vocabularyHits(['markdown'])).toEqual(['Utilise']);
  });

  it('matches the language case-insensitively and accepts `*` for every fence', () => {
    expect(fenceLanguageIsScanned('Markdown', ['markdown'])).toBe(true);
    expect(fenceLanguageIsScanned('md {.class}', ['md'])).toBe(true);
    expect(fenceLanguageIsScanned('', ['*'])).toBe(true);
    expect(fenceLanguageIsScanned('sh', ['markdown'])).toBe(false);
  });

  it('never reads the fence line itself as prose', () => {
    const text = '```markdown utilise\nUse the valve.\n```\n';
    const result = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    });
    expect(result.diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'))).toEqual(
      [],
    );
  });
});
