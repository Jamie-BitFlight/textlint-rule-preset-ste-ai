import { describe, expect, it } from 'vite-plus/test';
import { analyseTextDeterministic } from '../../src/analysis/analyse.js';
import {
  resolveConfig,
  resolveConfigForFile,
  SteAiConfigError,
  type SteAiConfigInput,
} from '../../src/core/config.js';

const BASE_DIR = '/project';

const FENCED = '# Guide\n\n```markdown\nUtilise the valve.\n```\n';
const WARNING = '# Guide\n\n> [!WARNING]\n> Utilise the valve.\n';

const vocabulary = (text: string, path: string, config: SteAiConfigInput) =>
  analyseTextDeterministic(text, { path, baseDir: BASE_DIR, config }).diagnostics.filter((d) =>
    d.ruleId.endsWith('unapproved-vocabulary'),
  );

describe('per-file overrides', () => {
  const config: SteAiConfigInput = {
    overrides: [
      {
        files: ['docs/**/*.md'],
        ignores: ['docs/legacy/**'],
        codeBlocks: { scanLanguages: ['markdown'] },
      },
    ],
  };

  it('applies an override only to the files it matches', () => {
    expect(vocabulary(FENCED, '/project/docs/guide.md', config)).toHaveLength(1);
    expect(vocabulary(FENCED, '/project/README.md', config)).toHaveLength(0);
  });

  it('matches a path given relative to the base directory', () => {
    expect(vocabulary(FENCED, 'docs/guide.md', config)).toHaveLength(1);
  });

  it('leaves out a file that `ignores` matches', () => {
    expect(vocabulary(FENCED, '/project/docs/legacy/old.md', config)).toHaveLength(0);
  });

  it('accepts a pattern that starts with `./`', () => {
    const dotted: SteAiConfigInput = {
      overrides: [
        {
          files: ['./docs/**/*.md'],
          ignores: ['./docs/legacy/**'],
          codeBlocks: { scanLanguages: ['markdown'] },
        },
      ],
    };
    expect(vocabulary(FENCED, '/project/docs/guide.md', dotted)).toHaveLength(1);
    expect(vocabulary(FENCED, '/project/docs/legacy/old.md', dotted)).toHaveLength(0);
  });

  it('lets an override allow autofix inside admonitions for its files', () => {
    const allow: SteAiConfigInput = {
      overrides: [{ files: ['runbooks/*.md'], autofix: { allowInAdmonitions: true } }],
    };
    const [inRunbook] = vocabulary(WARNING, '/project/runbooks/a.md', allow);
    const [elsewhere] = vocabulary(WARNING, '/project/guide.md', allow);
    expect(inRunbook?.fix).toBeDefined();
    expect(elsewhere?.fix).toBeUndefined();
    expect(elsewhere?.suggestions).toEqual(inRunbook?.suggestions);
  });

  it('merges objects key by key, replaces arrays, and lets a later override win', () => {
    const resolved = resolveConfigForFile(
      {
        approvedTerms: ['Base'],
        autofix: { allowSemanticFixes: true },
        overrides: [
          { files: ['*.md'], approvedTerms: ['First'], autofix: { allowInAdmonitions: true } },
          { files: ['a.md'], approvedTerms: ['Second'] },
        ],
      },
      'a.md',
      BASE_DIR,
    );
    expect(resolved.approvedTerms).toEqual(['Second']);
    expect(resolved.autofix.allowSemanticFixes).toBe(true);
    expect(resolved.autofix.allowInAdmonitions).toBe(true);
  });

  it('returns the base configuration when no path is given', () => {
    expect(resolveConfigForFile(config, undefined, BASE_DIR).codeBlocks.scanLanguages).toEqual([]);
  });
});

const issuesOf = (input: unknown): readonly { path: string }[] => {
  try {
    resolveConfig(input);
  } catch (error) {
    if (error instanceof SteAiConfigError) return error.issues;
    throw error;
  }
  return [];
};

describe('override validation', () => {
  it('rejects an invalid setting in an override that matches no file', () => {
    expect(
      issuesOf({ overrides: [{ files: ['nothing/**'], codeBlocks: { scanLanguage: ['md'] } }] }),
    ).toContainEqual(expect.objectContaining({ path: 'overrides.0.codeBlocks' }));
  });

  it('refuses a rule pack, pack trust or nested overrides per file', () => {
    const paths = issuesOf({
      overrides: [
        { files: ['*.md'], rulePack: './p.json', trustedRulePackIds: ['x'], overrides: [] },
      ],
    }).map((issue) => issue.path);
    expect(paths).toEqual(
      expect.arrayContaining([
        'overrides.0.rulePack',
        'overrides.0.trustedRulePackIds',
        'overrides.0.overrides',
      ]),
    );
  });

  it('requires at least one `files` pattern', () => {
    expect(issuesOf({ overrides: [{ files: [] }] })).toContainEqual(
      expect.objectContaining({ path: 'overrides.0.files' }),
    );
  });
});
