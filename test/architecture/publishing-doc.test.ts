import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';

/**
 * Pins the names and the release sequence that docs/publishing.md tells a maintainer to rely on.
 * The doc says: a push to `main` runs **Create semantic release tag**, which signs in with the
 * GitHub App from `RELEASE_APP_ID` and `RELEASE_APP_PRIVATE_KEY` and pushes a `v` tag. That tag
 * starts **Publish package** (`publish.yml`) in the `npm` environment, with OIDC. A rename in a
 * workflow fails this test, so the setup steps cannot silently go stale. The npm-side rule (a
 * trusted publisher needs an existing package) is npm's behaviour, and no test here can pin it.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');
const read = (path: string): string => readFileSync(resolve(ROOT, path), 'utf8');

const doc = read('docs/publishing.md');
const releaseTag = read('.github/workflows/release-tag.yml');
const publish = read('.github/workflows/publish.yml');

describe('docs/publishing.md matches the release workflows', () => {
  it('names the tag workflow, and that workflow runs on a push to main', () => {
    const name = /^name: (.+)$/mu.exec(releaseTag)?.[1];
    expect(name).toBe('Create semantic release tag');
    expect(doc).toContain(`**${name}**`);
    expect(releaseTag).toMatch(/^on:\n {2}push:\n {4}branches: \[main\]$/mu);
    expect(doc).toContain('The tag workflow runs on each push to `main`.');
  });

  it('names the App variable and secret that the tag workflow reads', () => {
    for (const ref of ['vars.RELEASE_APP_ID', 'secrets.RELEASE_APP_PRIVATE_KEY']) {
      expect(releaseTag).toContain(`\${{ ${ref} }}`);
      expect(doc).toContain(`\`${ref.split('.')[1]}\``);
    }
  });

  it('names the publish workflow, its file, its environment, and its tag trigger', () => {
    const name = /^name: (.+)$/mu.exec(publish)?.[1];
    expect(name).toBe('Publish package');
    expect(doc).toContain(`**${name}**`);
    expect(doc).toContain('workflow filename `publish.yml`');
    expect(publish).toMatch(/^on:\n {2}push:\n {4}tags: \['v\*'\]$/mu);
    expect(publish).toMatch(/^ {4}environment: npm$/mu);
    expect(doc).toContain('Name the environment `npm`.');
    expect(doc).toContain('environment `npm`.');
    expect(publish).toMatch(/^ {6}id-token: write$/mu);
  });

  it('does not let a failed publish remove the tag', () => {
    // The doc says "The tag stays" after a failed publish. Neither workflow deletes a tag.
    for (const workflow of [releaseTag, publish]) {
      expect(workflow).not.toMatch(/push\s+\S*\s*--delete|push\s+\S+\s+:refs\/tags|tag\s+-d/u);
    }
  });
});
