import { defineConfig } from 'vite-plus';

const entries = {
  'analysis/analyse': 'src/analysis/analyse.ts',
  'cli/main': 'src/cli/main.ts',
  'core/index': 'src/core/index.ts',
  'deterministic/index': 'src/deterministic/index.ts',
  'evaluation/index': 'src/evaluation/index.ts',
  'fixture-tools/index': 'src/fixture-tools/index.ts',
  'model-client/index': 'src/model-client/index.ts',
  'rule-pack/index': 'src/rule-pack/index.ts',
  'semantic/index': 'src/semantic/index.ts',
  'textlint/index': 'src/textlint/index.ts',
  'textlint/preset': 'src/textlint/preset.ts',
};

export default defineConfig({
  pack: {
    entry: entries,
    root: 'src',
    outDir: 'dist',
    platform: 'node',
    target: 'node22',
    format: 'esm',
    fixedExtension: false,
    unbundle: true,
    dts: true,
    sourcemap: true,
    clean: true,
    deps: { neverBundle: true },
  },
  lint: {
    // `.claude/` holds agent configuration and vendored third-party skills (pstack, recorded in
    // `skills-lock.json`), whose scripts follow their upstream's lint rules, not this repository's.
    // `.prettierignore` excludes the same directory from formatting.
    ignorePatterns: ['.claude/**'],
    plugins: ['typescript', 'unicorn', 'oxc', 'import', 'promise', 'vitest'],
    categories: {
      correctness: 'error',
      suspicious: 'error',
    },
    env: {
      builtin: true,
      node: true,
    },
    options: {
      typeAware: true,
      typeCheck: true,
    },
    rules: {
      'vitest/valid-expect': ['error', { maxArgs: 2 }],
      'promise/always-return': ['error', { ignoreLastCallback: true }],
      'eslint/no-underscore-dangle': ['error', { allow: ['__dirname', '_multiCache'] }],
    },
  },
  fmt: {
    singleQuote: true,
    printWidth: 100,
    trailingComma: 'all',
    semi: true,
    arrowParens: 'always',
    // One line per paragraph in Markdown. Hard-wrapped prose breaks copy and paste.
    proseWrap: 'never',
  },
  run: {
    tasks: {
      'fixtures:fetch': {
        command: 'node scripts/fetch-sources.mjs',
        cache: false,
      },
      'fixtures:validate': {
        command: ['vp pack', 'node scripts/validate-fixtures.mjs'],
        cache: false,
      },
      'eval:semantic': {
        command: ['vp pack', 'node scripts/evaluate-semantic.mjs'],
        cache: false,
      },
      verify: {
        command: ['vp check', 'vp pack', 'vp test', 'vp run fixtures:validate'],
        cache: false,
      },
    },
  },
  test: {
    include: ['test/**/*.test.ts'],
    environment: 'node',
    globals: true,
    testTimeout: 20_000,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/index.ts'],
      reporter: ['text-summary', 'lcov'],
      thresholds: {
        statements: 90,
        branches: 79,
        functions: 90,
        lines: 92,
      },
    },
  },
  staged: {
    // Runs from `.vite-hooks/pre-commit` via `vp staged`. `vp check --fix` type-checks the whole
    // project on every invocation regardless of which paths are passed (see `vp check --help`),
    // so source and prose are split: source files pay that cost. Markdown formats, then runs the
    // dogfood ratchet. Other config files only format.
    // `--no-error-on-unmatched-pattern` keeps a commit that only touches `.prettierignore`d paths
    // (e.g. `.claude/**`, `package-lock.json`) from hard-failing once `vp fmt --write` filters the
    // staged glob down to zero targets.
    '*.{ts,mjs}': 'vp check --fix',
    '*.md': [
      'vp fmt --write --no-error-on-unmatched-pattern',
      // Ratchets the staged Markdown against this repository's own preset, the same rule CI's
      // `dogfood` job applies to the whole corpus. Needs a current `dist/` (run `vp pack`). When
      // `dist/` is missing or older than `src/`, it prints a warning and exits 0 without linting.
      'node scripts/ci/check-dogfood-lint.mjs --files',
    ],
    '*.{json,yml,yaml}': 'vp fmt --write --no-error-on-unmatched-pattern',
  },
});
