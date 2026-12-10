/**
 * Cheap checks that keep work away from the NLP modules (`compromise`, `wink-nlp`).
 *
 * Each rule that consults a module first asks a question that needs no tagger. An example is "does
 * this sentence contain a comma or a conjunction at all?". When the answer shows that the module
 * output cannot change the result, the rule skips the module for that sentence. A gate must never
 * change a result. It may only skip work.
 *
 * The batch classification of block modes (`sentencesOpenImperative`) is not a gate, but it is
 * switched the same way. With the gates off, each block is classified on its own.
 *
 * `test/fixtures/nlp-gates.test.ts` turns every gate off with {@link setNlpGatesEnabled}. It then
 * runs the modules on every sentence of the fixture corpus, and requires the same output as the
 * gated run. Production code never turns the gates off.
 */
let gatesEnabled = true;

/** True unless a test turned the gates off. */
export function nlpGatesEnabled(): boolean {
  return gatesEnabled;
}

/** Test hook: turn every gate on or off. */
export function setNlpGatesEnabled(enabled: boolean): void {
  gatesEnabled = enabled;
}
