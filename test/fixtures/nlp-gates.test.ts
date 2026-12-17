import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { analyseTextDeterministic, type AnalysisResult } from '../../src/analysis/analyse.js';
import { setNlpGatesEnabled } from '../../src/core/nlp-gates.js';
import { fixtureManifestSchema } from '../../src/fixture-tools/manifest-schema.js';

/**
 * The gates in `src/core/nlp-gates.ts` may skip work, but never change a result.
 *
 * Each document is analysed twice: once with the gates on, and once with the gates off, so that the
 * NLP modules run on every sentence. The two results must be equal. The documents are the fixture
 * originals and this repository's own Markdown documentation. Every candidate rule is on, in both
 * of its modes: as a candidate for adjudication, and as a `review-required` diagnostic.
 */
const ROOT = resolve(import.meta.dirname, '..', '..');
const FIXTURES = join(ROOT, 'fixtures');
const manifest = fixtureManifestSchema.parse(
  JSON.parse(readFileSync(join(FIXTURES, 'manifest.json'), 'utf8')),
);

const documents = [
  ...manifest.fixtures.map((fixture) => fixture.originalPath),
  ...readdirSync(join(ROOT, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .map((name) => `../docs/${name}`),
  '../README.md',
].map((relative) => ({
  name: relative,
  text: readFileSync(join(FIXTURES, relative), 'utf8'),
}));

const CANDIDATE_RULES = [
  'passive-voice-candidate',
  'noun-cluster-candidate',
  'ambiguous-pronoun-candidate',
  'one-instruction-per-sentence',
] as const;

const configFor = (adjudicate: boolean) => ({
  rules: Object.fromEntries(CANDIDATE_RULES.map((id) => [id, { adjudicate }])),
});

/** The parts of a result that a gate could change. */
const observable = (result: AnalysisResult) => ({
  modes: result.document.blocks.map((block) => [block.id, block.mode]),
  diagnostics: result.diagnostics,
  candidates: result.candidates,
});

const analyseWithGates = (text: string, adjudicate: boolean, gates: boolean) => {
  setNlpGatesEnabled(gates);
  try {
    return observable(
      analyseTextDeterministic(text, { format: 'markdown', config: configFor(adjudicate) }),
    );
  } finally {
    setNlpGatesEnabled(true);
  }
};

afterEach(() => {
  setNlpGatesEnabled(true);
});

describe('NLP gates', () => {
  it.each(documents.flatMap((doc) => [true, false].map((adjudicate) => ({ ...doc, adjudicate }))))(
    'give the same result as the ungated modules: $name (adjudicate $adjudicate)',
    ({ text, adjudicate }) => {
      const gated = analyseWithGates(text, adjudicate, true);
      const ungated = analyseWithGates(text, adjudicate, false);
      expect(gated).toEqual(ungated);
    },
  );

  it('let every candidate rule report on the corpus', () => {
    // Guards the test above against a vacuous pass: each gated rule must produce output here.
    const reported = new Set<string>();
    for (const { text } of documents) {
      const result = analyseWithGates(text, true, true);
      for (const candidate of result.candidates) reported.add(candidate.ruleId);
    }
    expect([...reported].toSorted()).toEqual([...CANDIDATE_RULES].toSorted());
  });
});
