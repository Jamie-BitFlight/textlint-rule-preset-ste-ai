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

  it('reads a listed fence inside a blockquote', () => {
    const text = '> ```markdown\n> Utilise the valve.\n> ```\n';
    const result = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    });
    const hits = result.diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('keeps the admonition autofix policy for a listed fence inside a warning', () => {
    const text = '> [!WARNING]\n>\n> ~~~markdown\n> Utilise the valve.\n> ~~~\n';
    const hits = (allowInAdmonitions: boolean) =>
      analyseTextDeterministic(text, {
        config: { codeBlocks: { scanLanguages: ['markdown'] }, autofix: { allowInAdmonitions } },
      }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits(false).map((d) => d.fix)).toEqual([undefined]);
    expect(hits(true).map((d) => d.fix !== undefined)).toEqual([true]);
  });

  it('keeps a fence inside a listed fence protected, also when it has a listed language', () => {
    const text = '````markdown\nUse the valve.\n\n```markdown\nUtilise the valve.\n```\n````\n';
    const result = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    });
    expect(result.diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'))).toEqual(
      [],
    );
  });

  it('does not let an admonition opener at the end of a listed fence reach the prose after it', () => {
    const text = '```markdown\nUse the valve.\n\n[WARNING]\n```\n\nUtilise the valve.\n';
    const [hit] = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hit?.fix).toBeDefined();
  });

  it('reads a listed fence inside nested blockquotes as prose, not as indented code', () => {
    const text = '> > ~~~markdown\n> > Utilise the valve.\n> > ~~~\n';
    const result = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    });
    const hits = result.diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('ends an unclosed fence inside a blockquote where the blockquote ends', () => {
    for (const fence of ['```', '~~~']) {
      const text = `> ${fence}sh\n> echo ok\n\nUtilise the valve.\n`;
      const hits = analyseTextDeterministic(text).diagnostics.filter((d) =>
        d.ruleId.endsWith('unapproved-vocabulary'),
      );
      expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
    }
  });

  it('gives a pending opener to a listed fence and not to the prose after it', () => {
    const text = '[WARNING]\n\n```markdown\nUse the valve.\n```\n\nUtilise the valve.\n';
    const [hit] = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hit?.fix).toBeDefined();
  });

  it('does not close a top-level fence at a quoted fence line inside it', () => {
    const text = '```sh\n> ```\necho a\n```\n\nUtilise the valve.\n';
    const hits = analyseTextDeterministic(text).diagnostics.filter((d) =>
      d.ruleId.endsWith('unapproved-vocabulary'),
    );
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('reads a listed fence inside a list item with 4 columns of indentation', () => {
    for (const fence of ['```', '~~~']) {
      const text = `1. Step.\n\n    ${fence}markdown\n    Utilise the valve.\n    ${fence}\n\nUse it.\n`;
      const hits = analyseTextDeterministic(text, {
        config: { codeBlocks: { scanLanguages: ['markdown'] } },
      }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
      expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
    }
  });

  it('ends an unclosed fence in a list item where the list item ends', () => {
    const text = '1. Step.\n\n    ```sh\n    echo ok\n\nUtilise the valve.\n';
    const hits = analyseTextDeterministic(text).diagnostics.filter((d) =>
      d.ruleId.endsWith('unapproved-vocabulary'),
    );
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('does not close a top-level fence at a fence line with 4 columns of indentation', () => {
    const text = '~~~sh\n    ~~~\necho ok\n~~~\n\nUtilise the valve.\n';
    const hits = analyseTextDeterministic(text).diagnostics.filter((d) =>
      d.ruleId.endsWith('unapproved-vocabulary'),
    );
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('reads every paragraph of a listed fence in a list item, also after a blank line', () => {
    const text = '1. Step.\n\n    ~~~markdown\n\n    Utilise the valve.\n    ~~~\n';
    const hits = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('closes a fence in a list item with a 3-column content indent at a 4-column closing fence', () => {
    const text = '1. Step.\n\n   ~~~sh\n   echo ok\n    ~~~\n\nUtilise the valve.\n';
    const hits = analyseTextDeterministic(text).diagnostics.filter((d) =>
      d.ruleId.endsWith('unapproved-vocabulary'),
    );
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('reads a list paragraph after a fence with more indentation than its list item', () => {
    const text = '1. Step.\n\n     ~~~sh\n    echo ok\n    ~~~\n\n    Utilise the valve.\n';
    const hits = analyseTextDeterministic(text).diagnostics.filter((d) =>
      d.ruleId.endsWith('unapproved-vocabulary'),
    );
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });
});
