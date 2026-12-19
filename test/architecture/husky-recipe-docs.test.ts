import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { huskyRecipe } from '../../scripts/lib/husky-recipe.mjs';

/**
 * Pins the documented Husky recipe. `scripts/ci/check-husky-recipe.sh` runs it against partial
 * staging. These tests keep the two copies of it equal and keep it reading the index. Both read the
 * recipe through `scripts/lib/husky-recipe.mjs`, which gets the code block from the Markdown parser.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');

function documentedRecipe(file: string): string {
  const recipe = huskyRecipe(readFileSync(resolve(ROOT, file), 'utf8'));
  expect(recipe, `${file} has no '# .husky/pre-commit' sh block`).toBeDefined();
  return recipe!;
}

describe('the documented Husky recipe', () => {
  it('is the same in README.md and docs/pre-commit-hooks.md', () => {
    expect(documentedRecipe('README.md')).toBe(documentedRecipe('docs/pre-commit-hooks.md'));
  });

  it('reads the index, not the working tree', () => {
    const recipe = documentedRecipe('docs/pre-commit-hooks.md');
    expect(recipe).toContain('git checkout-index');
    expect(recipe).toContain('--cached');
  });
});

describe('huskyRecipe', () => {
  it('returns the body after the header line of the first matching sh block', () => {
    const markdown = [
      '```bash',
      '# .husky/pre-commit',
      'echo wrong language',
      '```',
      '',
      '```sh',
      '# .husky/pre-commit',
      'echo first',
      '```',
      '',
      '```sh',
      '# .husky/pre-commit',
      'echo second',
      '```',
      '',
    ].join('\n');
    expect(huskyRecipe(markdown)).toBe('echo first\n');
  });

  it('keeps a line that looks like a fence inside a longer fence', () => {
    const markdown = ['````sh', '# .husky/pre-commit', 'cat <<X', '```', 'X', '````', ''].join(
      '\n',
    );
    expect(huskyRecipe(markdown)).toBe('cat <<X\n```\nX\n');
  });

  it('is undefined when no sh block starts with the header', () => {
    expect(huskyRecipe('```sh\necho no header\n```\n')).toBeUndefined();
    expect(huskyRecipe('```sh\n# .husky/pre-commit\n```\n')).toBeUndefined();
    expect(huskyRecipe('# .husky/pre-commit\n')).toBeUndefined();
  });
});
