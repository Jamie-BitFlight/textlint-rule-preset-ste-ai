import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Pins the documented Husky recipe. `scripts/ci/check-husky-recipe.sh` runs it against partial
 * staging. These tests keep the two copies of it equal and keep it reading the index.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');

function huskyRecipe(file: string): string {
  const markdown = readFileSync(resolve(ROOT, file), 'utf8');
  const match = /```sh\n(# \.husky\/pre-commit\n[\s\S]*?)```/.exec(markdown);
  expect(match, `${file} has no '# .husky/pre-commit' sh block`).not.toBeNull();
  return match![1]!;
}

describe('the documented Husky recipe', () => {
  it('is the same in README.md and docs/pre-commit-hooks.md', () => {
    expect(huskyRecipe('README.md')).toBe(huskyRecipe('docs/pre-commit-hooks.md'));
  });

  it('reads the index, not the working tree', () => {
    const recipe = huskyRecipe('docs/pre-commit-hooks.md');
    expect(recipe).toContain('git checkout-index');
    expect(recipe).toContain('--cached');
  });
});
