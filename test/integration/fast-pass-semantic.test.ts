import { describe, expect, it } from 'vite-plus/test';
import { analyseText } from '../../src/analysis/analyse.js';
import type { SteAiConfigInput } from '../../src/core/config.js';
import type { CompletionRequest, ModelTransport } from '../../src/model-client/types.js';
import { TransportError } from '../../src/model-client/types.js';
import { FAST_DEFAULT_OFF } from '../../src/textlint/fast-defaults.js';

/**
 * Pins the claim in `docs/configuration.md` ("Fast and deep passes") about when the fast pass uses
 * the semantic service.
 *
 * The fast pass is the preset's own rule set with no `.ste-ai.json` entry for the candidate
 * generators: each rule in `FAST_DEFAULT_OFF` gets `enabled: false`, as in `getAnalysis`
 * (`src/textlint/adapter.ts`), and every other rule keeps its pack defaults.
 */
const fastRules: Record<string, Record<string, unknown>> = Object.fromEntries(
  [...FAST_DEFAULT_OFF].map((id) => [id, { enabled: false }]),
);

const TEXT = 'Remove the cover, install the filter.\n\nUtilise the bracket.\n';

/** A transport that records each request, then fails it so that no verdict is needed. */
function recordingTransport(): { transport: ModelTransport; requests: CompletionRequest[] } {
  const requests: CompletionRequest[] = [];
  return {
    requests,
    transport: {
      complete(request) {
        requests.push(request);
        return Promise.reject(new TransportError('recorded', 'http', false, 500));
      },
    },
  };
}

const evaluatorsCalled = async (config: SteAiConfigInput) => {
  const { transport, requests } = recordingTransport();
  const result = await analyseText(TEXT, { config, transport });
  return {
    requests: requests.length,
    evaluators: [...new Set(result.traces.map((t) => t.evaluatorId))],
  };
};

describe('the fast pass and the semantic service', () => {
  it('never calls the service when semantic analysis is off', async () => {
    const used = await evaluatorsCalled({
      rules: { ...fastRules, 'unapproved-vocabulary': { adjudicateSense: true } },
    });
    expect(used).toEqual({ requests: 0, evaluators: [] });
  });

  it('sends one-instruction-per-sentence candidates when semantic analysis is on', async () => {
    const used = await evaluatorsCalled({ semantic: { enabled: true }, rules: fastRules });
    expect(used.requests).toBeGreaterThan(0);
    expect(used.evaluators).toEqual(['one-instruction-per-sentence']);
  });

  it('also sends vocabulary sense checks when adjudicateSense is on', async () => {
    const used = await evaluatorsCalled({
      semantic: { enabled: true },
      rules: { ...fastRules, 'unapproved-vocabulary': { adjudicateSense: true } },
    });
    expect(used.evaluators.toSorted()).toEqual([
      'approved-word-sense',
      'one-instruction-per-sentence',
    ]);
  });
});
