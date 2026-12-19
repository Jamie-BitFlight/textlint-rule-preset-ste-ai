import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TextlintKernel } from '@textlint/kernel';
import type { TextlintPluginCreator } from '@textlint/types';
import markdownPluginModule from '@textlint/textlint-plugin-markdown';
import { afterEach, beforeEach, describe, expect, it } from 'vite-plus/test';
import { clearAnalysisCache } from '../../src/textlint/adapter.js';
import { rules, rulesConfig } from '../../src/textlint/preset.js';
import { clearSharedConfigCache } from '../../src/textlint/shared-config.js';

/**
 * The preset's fast default for its candidate generators, through the real textlint kernel.
 *
 * The rules are given to the kernel exactly as the preset declares them: each rule that
 * `rulesConfig` does not set to `false`, with its `rulesConfig` value as its options. With no
 * `.ste-ai.json`, the candidate generators report nothing, so the edit-time hook stays fast. A
 * `.ste-ai.json` `rules` entry for one of them turns it on, unless the entry sets
 * `enabled: false`.
 */
const kernel = new TextlintKernel();

// Same runtime shape check as `test/e2e/textlint-run.test.ts`'s `isTextlintPluginCreator`.
function asPlugin(value: unknown): TextlintPluginCreator {
  if (typeof value !== 'object' || value === null || !('Processor' in value)) {
    throw new Error('the markdown plugin is not TextlintPluginCreator-shaped');
  }
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- checked just above
  return value as TextlintPluginCreator;
}
const markdownPlugin = asPlugin(markdownPluginModule);

const CANDIDATES = [
  'passive-voice-candidate',
  'noun-cluster-candidate',
  'ambiguous-pronoun-candidate',
] as const;

// One passive, one long noun cluster, one bare demonstrative.
const TEXT =
  'The filter must be replaced every 500 hours.\n\n' +
  'Inspect the fuel pump pressure relief valve spring retainer clip.\n\n' +
  'The pump runs for ten seconds. This prevents cavitation.\n';

let baseDir: string;

beforeEach(() => {
  baseDir = mkdtempSync(join(tmpdir(), 'ste-ai-fast-default-'));
  clearSharedConfigCache();
  clearAnalysisCache();
});

afterEach(() => {
  rmSync(baseDir, { recursive: true, force: true });
  clearSharedConfigCache();
  clearAnalysisCache();
});

async function candidateFindings(shared?: object): Promise<Record<string, number>> {
  if (shared !== undefined) {
    writeFileSync(join(baseDir, '.ste-ai.json'), JSON.stringify(shared));
  }
  const result = await kernel.lintText(TEXT, {
    ext: '.md',
    filePath: join(baseDir, 'doc.md'),
    configBaseDir: baseDir,
    plugins: [{ pluginId: 'markdown', plugin: markdownPlugin }],
    rules: Object.entries(rules)
      .filter(([id]) => rulesConfig[id] !== false)
      .map(([ruleId, rule]) => ({ ruleId, rule, options: rulesConfig[ruleId] ?? true })),
  });
  return Object.fromEntries(
    CANDIDATES.map((id) => [id, result.messages.filter((m) => m.ruleId === id).length]),
  );
}

describe('fast default of the candidate generators', () => {
  it('reports no candidate without a .ste-ai.json', async () => {
    expect(await candidateFindings()).toEqual({
      'passive-voice-candidate': 0,
      'noun-cluster-candidate': 0,
      'ambiguous-pronoun-candidate': 0,
    });
  });

  it('turns each rule on with enabled: true in .ste-ai.json', async () => {
    const found = await candidateFindings({
      rules: Object.fromEntries(CANDIDATES.map((id) => [id, { enabled: true }])),
    });
    for (const id of CANDIDATES) expect(found[id]).toBeGreaterThan(0);
  });

  it('turns a rule on with any .ste-ai.json entry for it, as the configuration guide shows', async () => {
    const found = await candidateFindings({
      rules: { 'noun-cluster-candidate': { maxClusterLength: 4 } },
    });
    expect(found).toEqual({
      'passive-voice-candidate': 0,
      'noun-cluster-candidate': 1,
      'ambiguous-pronoun-candidate': 0,
    });
  });

  it('keeps a rule off when its .ste-ai.json entry sets enabled: false', async () => {
    const found = await candidateFindings({
      rules: { 'noun-cluster-candidate': { enabled: false, maxClusterLength: 4 } },
    });
    expect(found['noun-cluster-candidate']).toBe(0);
  });
});
