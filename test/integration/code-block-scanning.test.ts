import { describe, expect, it } from 'vite-plus/test';
import { analyseTextDeterministic } from '../../src/analysis/analyse.js';
import { fenceLanguageIsScanned } from '../../src/reader/markdown-reader.js';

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

  it('keeps the admonition autofix policy for a listed fence after a warning opener', () => {
    const text = '[WARNING]\n\n~~~markdown\nUtilise the valve.\n~~~\n';
    const hits = (allowInAdmonitions: boolean) =>
      analyseTextDeterministic(text, {
        config: { codeBlocks: { scanLanguages: ['markdown'] }, autofix: { allowInAdmonitions } },
      }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits(false).map((d) => d.fix)).toEqual([undefined]);
    expect(hits(true).map((d) => d.fix !== undefined)).toEqual([true]);
  });

  it('keeps a listed fence inside a blockquote or a list item protected', () => {
    // The parser removes the container prefix from each body line of such a fence, so its body is
    // not one source range. The fence fails closed: it stays code. See `scannedFences`.
    for (const text of [
      '> ```markdown\n> Utilise the valve.\n> ```\n',
      '> > ~~~markdown\n> > Utilise the valve.\n> > ~~~\n',
      '1. Step.\n\n    ~~~markdown\n    Utilise the valve.\n    ~~~\n',
      '  ~~~markdown\n  Utilise the valve.\n  ~~~\n',
      // An indented opening fence is not read, also when its body has no indentation.
      '  ```markdown\nUtilise the valve.\n  ```\n',
    ]) {
      const result = analyseTextDeterministic(text, {
        config: { codeBlocks: { scanLanguages: ['markdown'] } },
      });
      expect(result.diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'))).toEqual(
        [],
      );
    }
  });

  it('reads a listed fence with Windows line endings', () => {
    const text = '```markdown\r\nUse the valve.\r\n\r\nUtilise the valve.\r\n```\r\n';
    const hits = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });

  it('reads an unclosed listed fence to the end of the document', () => {
    const text = '```markdown\nUtilise the valve.\n';
    const hits = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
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

  it('does not let a suppression directive in a listed fence reach the prose after it', () => {
    // A directive in a sample is shown, not given. An unended range directive in the sample used to
    // suppress every finding after the fence, to the end of the document.
    const text = [
      '```markdown',
      '<!-- ste-ai-ignore-start unapproved-vocabulary -- a sample -->',
      '',
      'Use the valve.',
      '```',
      '',
      'Utilise the valve.',
      '',
    ].join('\n');
    const result = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    });
    expect(
      result.diagnostics
        .filter((d) => d.ruleId.endsWith('unapproved-vocabulary'))
        .map((d) => text.slice(d.range.start, d.range.end)),
    ).toEqual(['Utilise']);
    expect(result.suppressions).toEqual([]);
  });

  it('keeps front matter at the start of a listed fence protected', () => {
    const text = '```markdown\n---\ntitle: Utilise the valve.\n---\n\nUse the valve.\n```\n';
    const result = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    });
    expect(result.diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'))).toEqual(
      [],
    );
  });

  it('reports source offsets for prose in a listed fence after earlier text', () => {
    const text = '# Guide\n\nIntro.\n\n```markdown\n# Example\n\nUtilise the valve.\n```\n';
    const [hit] = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hit === undefined ? undefined : text.slice(hit.range.start, hit.range.end)).toBe(
      'Utilise',
    );
    expect(hit?.range.start).toBe(text.indexOf('Utilise'));
  });

  it('does not let an admonition opener at the end of a listed fence reach the prose after it', () => {
    const text = '```markdown\nUse the valve.\n\n[WARNING]\n```\n\nUtilise the valve.\n';
    const [hit] = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hit?.fix).toBeDefined();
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

  it('reads a list paragraph after a fence with more indentation than its list item', () => {
    const text = '1. Step.\n\n     ~~~sh\n    echo ok\n    ~~~\n\n    Utilise the valve.\n';
    const hits = analyseTextDeterministic(text).diagnostics.filter((d) =>
      d.ruleId.endsWith('unapproved-vocabulary'),
    );
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(['Utilise']);
  });
  it('keeps inline code in a listed fence protected when a stray backtick comes before the fence', () => {
    // The stray backtick before the fence must not pair with a backtick inside the body. If it did,
    // `Utilise` in the sample would lose its inline-code protection and get an automatic fix.
    const text = 'The ` character.\n```markdown\nUse `Utilise`.\n```\n';
    const hits = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits).toEqual([]);
  });

  it('keeps inline code in a listed fence protected when a stray backtick is inside the body', () => {
    const text = '```markdown\nThe ` character.\n```\n\nUse `Utilise` here.\n';
    const hits = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits).toEqual([]);
  });
  it('masks each code span in each of many listed fences, and reads the prose around it', () => {
    // Many fences give many text units. Each code span and comment stays protected, and the prose
    // around it is still read.
    const fences = Array.from(
      { length: 50 },
      (_, k) => `Step ${k}.\n\n\`\`\`markdown\nUtilise \`utilise\` <!-- utilise --> now.\n\`\`\`\n`,
    );
    const text = fences.join('\n');
    const hits = analyseTextDeterministic(text, {
      config: { codeBlocks: { scanLanguages: ['markdown'] } },
    }).diagnostics.filter((d) => d.ruleId.endsWith('unapproved-vocabulary'));
    expect(hits.map((d) => text.slice(d.range.start, d.range.end))).toEqual(
      Array.from({ length: 50 }, () => 'Utilise'),
    );
  });
});
