import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Pins what this repository's own pre-commit configuration claims.
 *
 * The `staged` block must run the prose ratchet on Markdown, which is the gap issue #140 recorded.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');

describe('this repository’s own pre-commit configuration', () => {
  it('ratchets staged Markdown against its own preset, after formatting it', () => {
    const source = readFileSync(resolve(ROOT, 'vite.config.ts'), 'utf8');
    const entry = /'\*\.md': \[([\s\S]*?)\],/.exec(source);
    expect(entry, "vite.config.ts's staged block has no '*.md' command list").not.toBeNull();
    const body = entry![1]!;
    const format = body.indexOf("'vp fmt --write");
    const ratchet = body.indexOf("'node scripts/ci/check-dogfood-lint.mjs --files'");
    expect(format).toBeGreaterThan(-1);
    expect(ratchet).toBeGreaterThan(format);
  });
});
