import { createRequire } from 'node:module';
import type winkNLPType from 'wink-nlp';
import type { ItemToken, PartOfSpeech } from 'wink-nlp';
import type modelType from 'wink-eng-lite-web-model';

/**
 * POS-tagging substrate for `passive-voice-candidate`'s prototype tag-conditioned check.
 *
 * PROVENANCE: backed by `wink-nlp` plus the `wink-eng-lite-web-model` pretrained model — a real,
 * statistically trained POS tagger (universal-tagset: `VERB`, `ADJ`, `AUX`, `ADP`, …), not a
 * hand-rolled participle list. `compromise` (used elsewhere in this codebase, see
 * `src/core/pos-tags.ts`) has no passive-voice feature at all — confirmed directly, this is not
 * an oversight — so this is a separate, smaller substrate rather than a reuse of that module.
 *
 * This is explicitly a **prototype**: see the "Measured effect" note in
 * `docs/provisional-rules.md`'s `passive-voice-candidate` section for whether it is actually
 * better than the regex-plus-participle-list it can replace, not merely different.
 */

/**
 * PROVENANCE: lazily constructed, not module-load-time, per reviewer finding on this file
 * (r3700698045). `candidate-rules.ts` imports this module unconditionally as part of the
 * deterministic rule registry, so a module-level `winkNLP(model)` paid the pretrained model's
 * initialization cost on every run, even when `passive-voice-candidate` is disabled or no
 * regex-level passive match exists in the document. Deferring construction to first actual use
 * inside {@link buildWinkPosIndex} means that cost is paid only when a passive-voice check
 * genuinely runs. The module load itself is deferred the same way.
 */
let nlp: ReturnType<typeof winkNLPType> | undefined;
function ensureNlp(): ReturnType<typeof winkNLPType> {
  if (nlp === undefined) {
    // Both packages are CommonJS. They are loaded on first use, not at import time, so a run with
    // `passive-voice-candidate` turned off (the preset default) does not load them at all.
    const require = createRequire(import.meta.url);
    // `require` returns `any`; the `import type` declarations above name the real module shapes.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const winkNLP = require('wink-nlp') as typeof winkNLPType;
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    const model = require('wink-eng-lite-web-model') as typeof modelType;
    nlp = winkNLP(model);
  }
  return nlp;
}

/** A per-text cache of `wink-nlp` POS tags, keyed by character start offset within that text. */
export interface WinkPosIndex {
  tagAt(sourceStart: number): PartOfSpeech | undefined;
}

/**
 * Tag every token of `text` and index the tag by character start offset.
 *
 * `wink-nlp`'s typed API does not expose token character offsets directly. They are reconstructed
 * by accumulating each token's `precedingSpaces` (the exact whitespace `wink-nlp` skipped before
 * the token) and its own text length in document order — verified directly against known-offset
 * test strings to land on the same positions as a straightforward index scan would.
 */
export function buildWinkPosIndex(text: string): WinkPosIndex {
  const map = new Map<number, PartOfSpeech>();
  const wink = ensureNlp();
  const doc = wink.readDoc(text);
  let offset = 0;
  doc.tokens().each((token: ItemToken) => {
    // `wink-nlp` dispatches on the exact function reference passed to `out()`, so `wink.its.pos`/
    // `wink.its.precedingSpaces` must be forwarded unwrapped — a wrapper (even a transparent
    // pass-through arrow) was found, by direct testing, to make `out()` silently fall back to the
    // token's raw text instead of running the tagger. That is also why these are referenced
    // in-line rather than hoisted to a module-level constant, which would trip
    // `typescript/unbound-method` for the same reason a hoisted reference to any other interface
    // method would.
    // oxlint-disable-next-line typescript/unbound-method -- see comment above
    const pre = token.out(wink.its.precedingSpaces);
    if (typeof pre === 'string') offset += pre.length;
    const value = token.out();
    // oxlint-disable-next-line typescript/unbound-method -- see comment above
    const pos = token.out(wink.its.pos);
    // `token.out(nlp.its.pos)`'s typed return is a wider string type than `PartOfSpeech`; the
    // model's own tagset guarantees this narrows correctly, but the type checker cannot verify it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion
    if (typeof pos === 'string') map.set(offset, pos as PartOfSpeech);
    offset += value.length;
  });
  return {
    tagAt(sourceStart: number): PartOfSpeech | undefined {
      return map.get(sourceStart);
    },
  };
}
