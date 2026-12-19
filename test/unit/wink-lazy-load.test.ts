import { createRequire } from 'node:module';
import { describe, expect, it } from 'vite-plus/test';
import { analyseTextDeterministic } from '../../src/analysis/analyse.js';

/**
 * `wink-nlp` and its model load on the first passive-voice tag check, not at import time.
 *
 * This file must not import `src/core/wink-tags.ts` itself or call `buildWinkPosIndex` before the
 * first assertion. Vitest runs each test file in its own module graph, so another file that loads
 * the model does not affect this one.
 */
const requireCache = createRequire(import.meta.url).cache;
const winkLoaded = (): boolean =>
  Object.keys(requireCache).some((path) => /[\\/]node_modules[\\/]wink-/u.test(path));

describe('wink-nlp loading', () => {
  it('loads only when passive-voice-candidate checks a match', () => {
    const text = 'The filter must be replaced every 500 hours.\n';
    analyseTextDeterministic(text, {
      config: { rules: { 'passive-voice-candidate': { enabled: false } } },
    });
    expect(winkLoaded()).toBe(false);

    const result = analyseTextDeterministic(text, {
      config: { rules: { 'passive-voice-candidate': { adjudicate: true } } },
    });
    expect(result.candidates.map((c) => c.ruleId)).toContain('passive-voice-candidate');
    expect(winkLoaded()).toBe(true);
  });
});
