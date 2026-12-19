import { describe, expect, it, vi } from 'vite-plus/test';
import { resolveConfig, type SteAiConfigInput } from '../../src/core/config.js';
import { analyseDocument } from '../../src/core/document.js';
import { runDeterministicRules } from '../../src/core/runner.js';
import type {
  CandidatePassage,
  Diagnostic,
  DocumentFormat,
  Sentence,
} from '../../src/core/types.js';
import { deterministicRules } from '../../src/deterministic/index.js';
import {
  buildClaimingTermScanner,
  findCaseConflicts,
  findTerm,
  reportUncheckedGroup,
  type IndexedTermMatch,
  shadowedTermNotice,
  splitShadowedAdditional,
  type IssueReporter,
} from '../../src/deterministic/helpers.js';
import { provisionalRulePack } from '../../src/rule-pack/provisional-pack.js';

interface RunResult {
  readonly diagnostics: readonly Diagnostic[];
  readonly candidates: readonly CandidatePassage[];
  readonly text: string;
  quotesFor(ruleId: string): string[];
  forRule(ruleId: string): Diagnostic[];
}

function run(
  text: string,
  config: SteAiConfigInput = {},
  format: DocumentFormat = 'markdown',
): RunResult {
  const resolved = resolveConfig(config);
  const doc = analyseDocument(
    { id: 't', format, text },
    {
      protectedRegions: {
        approvedTerms: resolved.approvedTerms,
        extraPatterns: resolved.extraProtectedPatterns,
      },
      structure: { extraImperativeVerbs: resolved.extraImperativeVerbs },
    },
  );
  const result = runDeterministicRules({
    doc,
    rules: deterministicRules,
    config: resolved,
    pack: provisionalRulePack,
  });
  return {
    diagnostics: result.diagnostics,
    candidates: result.candidates,
    text,
    forRule: (ruleId) => result.diagnostics.filter((d) => d.ruleId === ruleId),
    quotesFor: (ruleId) =>
      result.diagnostics
        .filter((d) => d.ruleId === ruleId)
        .map((d) => text.slice(d.range.start, d.range.end)),
  };
}

describe('sentence-length-procedural', () => {
  const id = 'sentence-length-procedural';

  it('flags a genuinely complex instruction (long clauses, uncommon vocabulary)', () => {
    // 23 words, Flesch-Kincaid grade ~25 on masked text: nested relative clauses and low-frequency
    // vocabulary, not just length.
    const complex =
      'Verify that the subsystem, whose initialization sequence remains contingent upon a ' +
      'successfully negotiated authentication handshake, is not exhibiting nondeterministic ' +
      'behavior before you proceed.\n';
    expect(run(complex).forRule(id)).toHaveLength(1);
  });

  it('does not flag a short sentence regardless of vocabulary (below the readability floor)', () => {
    // Below the bundled `sentenceReadabilityFloorWords` (20), the grade-level formula is never
    // computed at all -- a sentence this short is presumed simple even though it is dense with
    // low-frequency words that would score a high grade if it were evaluated.
    const shortButJargonHeavy = 'Ascertain the aforementioned handshake prerequisite.\n';
    expect(run(shortButJargonHeavy).forRule(id)).toHaveLength(0);
  });

  it('flags a plain-but-dense instruction the old word-count rule would have missed', () => {
    // 20 words -- at the old bundled word limit, so the word-count rule never fired on it -- but
    // its Flesch-Kincaid grade level (masked) is already ~8.7, above the bundled procedural
    // threshold of 7. This is the flip side of the metric swap: some sentences that stayed under
    // the radar on word count alone are hard to read for reasons word count cannot see.
    const atOldWordLimit =
      'Remove the panel from the front of the enclosure before you continue with the next part of this task now.\n';
    const doc = analyseDocument({ id: 't', format: 'markdown', text: atOldWordLimit });
    expect(doc.sentences[0]?.words).toHaveLength(20);
    expect(run(atOldWordLimit).forRule(id)).toHaveLength(1);
  });

  it(
    'does not flag a long instruction made of enumerated identifiers (hard-negative concern), ' +
      'though the old word-count rule would have flagged it',
    () => {
      // 21 words: over the *old* 20-word procedural limit, so the pure word-count rule would have
      // flagged this. Scored on masked text, the identifiers contribute almost no syllables, so
      // the measured Flesch-Kincaid grade is ~2 -- far below the bundled threshold.
      const identifierHeavy =
        'Set the cache_size, busy_timeout, journal_mode, synchronous, wal_autocheckpoint, ' +
        'foreign_keys, secure_delete, temp_store, mmap_size, page_size, auto_vacuum, and ' +
        'cache_spill values to their documented defaults now.\n';
      const doc = analyseDocument({ id: 't', format: 'markdown', text: identifierHeavy });
      expect(doc.sentences[0]?.words.length).toBeGreaterThan(20);
      expect(run(identifierHeavy).forRule(id)).toHaveLength(0);
    },
  );

  it('respects a configured grade-level limit and floor', () => {
    // Aggressive overrides force the check onto a sentence the bundled defaults would ignore.
    const text = 'Remove the panel and then continue.\n';
    expect(run(text).forRule(id)).toHaveLength(0);
    expect(
      run(text, { rules: { [id]: { floorWords: 1, maxGradeLevel: 5 } } }).forRule(id),
    ).toHaveLength(1);
  });

  it('ignores headings by default and includes them when configured', () => {
    const heading = `# Install the panel and the bracket and the cover and the frame and the plate now\n`;
    expect(run(heading).forRule('sentence-length-descriptive')).toHaveLength(0);
    expect(
      run(heading, {
        rules: {
          'sentence-length-descriptive': { includeHeadings: true, floorWords: 5, maxGradeLevel: 5 },
        },
      }).forRule('sentence-length-descriptive'),
    ).toHaveLength(1);
  });

  it('still reports a long sentence that contains protected content', () => {
    // Regression: an earlier implementation dropped any diagnostic whose span merely overlapped a
    // protected region, which silently discarded every sentence-length finding for sentences
    // containing a quantity, an identifier or an inline code span. This sentence mixes protected
    // content with enough ordinary prose that its masked-text grade level still clears the bundled
    // threshold.
    const text =
      'Torque each of the four M6 bolts to 25 Nm and then run `make verify` before you refit the ' +
      'upper access cover and the lower access cover.\n';
    const result = run(text);
    expect(result.forRule(id)).toHaveLength(1);
    expect(
      result.text.slice(result.forRule(id)[0]?.range.start, result.forRule(id)[0]?.range.end),
    ).toContain('Torque each of the four');
  });
});

describe('sentence-length-descriptive', () => {
  const id = 'sentence-length-descriptive';

  it('applies the descriptive limit to genuinely complex descriptive prose', () => {
    const text =
      'The controller monitors the supply voltage and the ambient temperature and then reports both of these values to the host system over the diagnostic bus once every second.\n';
    const result = run(text);
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule('sentence-length-procedural')).toHaveLength(0);
  });

  it(
    'does not flag a long descriptive sentence made of enumerated identifiers (hard-negative ' +
      'concern), though the old word-count rule would have flagged it',
    () => {
      // 26 words: over the *old* 25-word descriptive limit. Masked-text Flesch-Kincaid grade is
      // ~2.8, far below the bundled descriptive threshold of 8.
      const identifierHeavy =
        'The diagnostic log records cache_size, busy_timeout, journal_mode, synchronous, ' +
        'wal_autocheckpoint, foreign_keys, secure_delete, temp_store, mmap_size, page_size, ' +
        'auto_vacuum, cache_spill, recursive_triggers, legacy_alter_table, ' +
        'reverse_unordered_selects, short_column_names, and read_uncommitted for every open ' +
        'session.\n';
      const doc = analyseDocument({ id: 't', format: 'markdown', text: identifierHeavy });
      expect(doc.sentences[0]?.words.length).toBeGreaterThan(25);
      expect(run(identifierHeavy).forRule(id)).toHaveLength(0);
    },
  );

  it('flags a genuinely complex descriptive sentence regardless of identifiers present', () => {
    const text =
      'Notwithstanding the aforementioned configuration constraints, the subsystem, whose ' +
      'initialization sequence is contingent upon prior successful negotiation of an ' +
      'authenticated handshake protocol, may nevertheless exhibit nondeterministic behavior ' +
      'under sustained concurrent load.\n';
    expect(run(text).forRule(id)).toHaveLength(1);
  });
});

describe('unapproved-vocabulary', () => {
  const id = 'unapproved-vocabulary';

  it('flags a listed word and offers the alternative', () => {
    const result = run('Utilise the bracket.\n');
    expect(result.quotesFor(id)).toEqual(['Utilise']);
    expect(result.forRule(id)[0]?.suggestions).toEqual(['use']);
  });

  it('attaches a fix only for a pack entry marked meaning-preserving', () => {
    expect(run('Utilise the bracket.\n').forRule(id)[0]?.fix?.text).toBe('Use');
    expect(run('Commence the test.\n').forRule(id)[0]?.fix).toBeUndefined();
  });

  it('prefers the longest matching phrase', () => {
    expect(run('Prior to the test, stop the pump.\n').quotesFor(id)).toEqual(['Prior to']);
  });

  it('never matches inside protected content', () => {
    expect(run('Run `utilise --now` and open /opt/utilise/bin.\n').forRule(id)).toHaveLength(0);
  });

  it('honours an allow list and additional terms', () => {
    expect(
      run('Utilise it.\n', { rules: { [id]: { allow: ['utilise'] } } }).forRule(id),
    ).toHaveLength(0);
    const extra = run('Leverage the API.\n', {
      rules: { [id]: { additional: { leverage: ['use'] } } },
    });
    expect(extra.quotesFor(id)).toEqual(['Leverage']);
    expect(extra.forRule(id)[0]?.fix).toBeUndefined();
  });

  it('preserves capitalisation in the fix', () => {
    expect(run('WHILST the pump runs, wait.\n').forRule(id)[0]?.fix?.text).toBe('WHILE');
  });
});

describe('preferred-terminology', () => {
  const id = 'preferred-terminology';

  it('flags a non-preferred spelling and fixes it', () => {
    const result = run('Open the web site now.\n');
    expect(result.quotesFor(id)).toEqual(['web site']);
    expect(result.forRule(id)[0]?.fix?.text).toBe('website');
  });

  it('reports without a fix when the pack marks the entry unsafe', () => {
    const result = run('The start-up sequence runs.\n');
    expect(result.forRule(id)[0]?.fix).toBeUndefined();
  });
});

/**
 * Runs a fixed document, exposing notices that the `run()` helper above discards. The second
 * sentence carries a contraction so `no-contractions` -- unrelated to `additional`'s own conflict
 * -- has something to genuinely find, not just something it happens not to flag.
 */
function runRaw(config: SteAiConfigInput) {
  const resolved = resolveConfig(config);
  const doc = analyseDocument({
    id: 't',
    format: 'markdown',
    text: "Use the tool. Don't touch the busbar.\n",
  });
  return runDeterministicRules({
    doc,
    rules: deterministicRules,
    config: resolved,
    pack: provisionalRulePack,
  });
}

/** Scan the first sentence of `text`, and keep the text and term index of each match. */
const scannedTerms = (scan: (sentence: Sentence) => readonly IndexedTermMatch[], text: string) => {
  const sentence = analyseDocument({ id: 't', format: 'markdown', text }).sentences[0];
  if (sentence === undefined) throw new Error('expected at least one sentence');
  return scan(sentence).map(({ text: matched, termIndex }) => ({ text: matched, termIndex }));
};
const phrases = (count: number) =>
  Array.from({ length: count }, (_, i) => `alpha${i} beta${i} gamma${i} delta${i}`);

/**
 * `additional` keys are matched case-insensitively (`termPattern()` in `src/deterministic/
 * helpers.ts`), so `Use` and `use` claim the same span. Before #125's fix, JSON key order silently
 * decided which alternatives list applied.
 */
describe('case-equivalent "additional" keys are rejected, not silently order-dependent (#125)', () => {
  it('rejects conflicting case-equivalent keys in unapproved-vocabulary, both key orders', () => {
    const orderA = runRaw({
      rules: {
        'unapproved-vocabulary': { additional: { Use: ['employ'], use: ['apply'] } },
      },
    });
    const orderB = runRaw({
      rules: {
        'unapproved-vocabulary': { additional: { use: ['apply'], Use: ['employ'] } },
      },
    });

    for (const result of [orderA, orderB]) {
      expect(result.diagnostics.some((d) => d.ruleId === 'unapproved-vocabulary')).toBe(false);
      const notice = result.notices.find((n) => n.code === 'rule-options-invalid');
      expect(notice?.detail).toEqual({ ruleId: 'unapproved-vocabulary' });
      expect(notice?.message).toContain('"Use"');
      expect(notice?.message).toContain('"use"');
    }
  });

  it('accepts case-equivalent keys that resolve to the same alternatives', () => {
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': { additional: { Use: ['employ'], use: ['employ'] } },
      },
    });

    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(false);
    expect(result.diagnostics.some((d) => d.ruleId === 'unapproved-vocabulary')).toBe(true);
  });

  it('accepts case-equivalent keys whose raw alternatives sanitize to the same value (Codex review)', () => {
    // The equality check compared raw alternatives, but every alternative is sanitized
    // (stripUnsafeCharacters) before it ever reaches a diagnostic or fix. Two keys whose raw
    // alternatives differ only in a control character that sanitizes away -- a tab vs. a plain
    // space, here -- produce the identical effective replacement and have no real conflict, even
    // though the raw arrays themselves are different strings.
    const tab = String.fromCharCode(0x09);
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': {
          additional: { Use: [`sign${tab}in`], use: ['sign in'] },
        },
      },
    });

    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(false);
    expect(result.diagnostics.some((d) => d.ruleId === 'unapproved-vocabulary')).toBe(true);
  });

  it('accepts case-equivalent preferred-terminology keys whose raw replacements sanitize to the same value (Codex review)', () => {
    const tab = String.fromCharCode(0x09);
    const result = runRaw({
      rules: {
        'preferred-terminology': { additional: { Use: `sign${tab}in`, use: 'sign in' } },
      },
    });

    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(false);
  });

  it('accepts case-equivalent keys whose alternatives resolve to the same empty list after visibility filtering (Codex review)', () => {
    // The comparator was fixed (above) to compare sanitized values, but that alone was not enough:
    // an alternative that sanitizes to no visible content (a lone ZWJ, here) is also dropped from
    // the array entirely at runtime (`hasVisibleContent`, see unapprovedVocabularyRule.run()), so
    // `Use: [ZWJ]` and `use: []` resolve to the identical empty alternatives list even though their
    // sanitized-but-not-yet-filtered arrays look different (`[ZWJ]` vs `[]`).
    const zwj = String.fromCharCode(0x200d);
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': { additional: { Use: [zwj], use: [] } },
      },
    });

    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(false);
  });

  it('accepts case-equivalent preferred-terminology keys whose replacements are both invisible-only (Codex review)', () => {
    // A ZWJ-only replacement and a ZWNJ-only replacement look different once sanitized, but
    // preferredTerminologyRule.run()'s own hasReplacement check treats any invisible-only
    // replacement identically as "no usable replacement" -- these two are not a real conflict.
    const zwj = String.fromCharCode(0x200d);
    const zwnj = String.fromCharCode(0x200c);
    const result = runRaw({
      rules: {
        'preferred-terminology': { additional: { Use: zwj, use: zwnj } },
      },
    });

    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(false);
  });

  it('does not reject a conflict whose keys are both disabled via allow (Codex review)', () => {
    // `run()` filters `additional` entries through `allow` (case-insensitively) before matching,
    // so `{ additional: { Use: [...], use: [...] }, allow: ['use'] }` has no runtime ambiguity at
    // all: neither key ever reaches `findTerm`. Validating the unfiltered map rejected this
    // perfectly valid configuration on a conflict that can never actually occur.
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': {
          additional: { Use: ['employ'], use: ['apply'] },
          allow: ['use'],
        },
      },
    });

    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(false);
  });

  it('still rejects a conflict when allow disables only one of the two keys', () => {
    // Filtering must be case-insensitive and per-key, not "any entry present in allow clears the
    // whole map": disabling `Use` alone leaves `use` on its own, so there is no conflict left
    // either -- this proves the filter narrows to the *other* remaining key correctly, not that it
    // happens to clear everything whenever `allow` is non-empty.
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': {
          additional: { Use: ['employ'], use: ['apply'], leverage: ['employ'] },
          allow: ['leverage'],
        },
      },
    });

    const notice = result.notices.find((n) => n.code === 'rule-options-invalid');
    expect(notice?.message).toContain('"Use"');
    expect(notice?.message).toContain('"use"');
  });

  it('rejects conflicting case-equivalent keys in preferred-terminology, both key orders', () => {
    const orderA = runRaw({
      rules: {
        'preferred-terminology': { additional: { Use: 'employ', use: 'apply' } },
      },
    });
    const orderB = runRaw({
      rules: {
        'preferred-terminology': { additional: { use: 'apply', Use: 'employ' } },
      },
    });

    for (const result of [orderA, orderB]) {
      expect(result.diagnostics.some((d) => d.ruleId === 'preferred-terminology')).toBe(false);
      const notice = result.notices.find((n) => n.code === 'rule-options-invalid');
      expect(notice?.detail).toEqual({ ruleId: 'preferred-terminology' });
    }
  });

  it('does not reject unrelated rules when one rule’s additional map conflicts', () => {
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': { additional: { Use: ['employ'], use: ['apply'] } },
      },
    });

    // The malformed rule is skipped; every other rule still ran (mirrors the `unknown-rule-id`
    // degrade-not-fail contract in `test/unit/config-strictness.test.ts`). `no-contractions` has a
    // real contraction to find in `runRaw`'s fixture text, so this proves it actually ran rather
    // than merely failing to flag text it was never going to flag anyway.
    expect(result.notices.filter((n) => n.level === 'error')).toHaveLength(1);
    expect(result.diagnostics.some((d) => d.ruleId === 'no-contractions')).toBe(true);
  });

  it('sanitizes the conflicting keys before naming them in the notice message', () => {
    // A pack's own `rules[].options` field is an unconstrained `z.record(z.string(),
    // z.unknown())` (`rulePackRuleSpecSchema` in `src/rule-pack/schema.ts`) and is merged as the
    // base of `rawOptions` before schema validation (`src/core/runner.ts`), so a case-conflicting
    // `additional` key can itself be pack-controlled, not just operator-typed. The notice message
    // is rendered verbatim by the CLI and by the textlint adapter's run-level notice reporting, so
    // it needs the same control-character/bidi-override stripping as `Diagnostic.message`.
    //
    // The bidi-override character sits *inside* both keys, at the same position, so the keys stay
    // case-equivalent (`.toLowerCase()` doesn't touch it) -- appending it only to one key instead
    // would make the two keys genuinely different strings, not case variants, and the conflict
    // detector would never fire at all.
    const bidiOverride = String.fromCharCode(0x202e);
    const keyA = `U${bidiOverride}se`;
    const keyB = `u${bidiOverride}se`;
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': { additional: { [keyA]: ['employ'], [keyB]: ['apply'] } },
      },
    });

    const notice = result.notices.find((n) => n.code === 'rule-options-invalid');
    expect(notice?.message).toBeDefined();
    expect(notice?.message).not.toContain(bidiOverride);
    expect(notice?.message).toContain('"Use"');
    expect(notice?.message).toContain('"use"');
  });

  it('catches a Unicode case fold "toLowerCase()" itself does not compute', () => {
    // `termPattern()`'s `/iu` flag matches on full Unicode case folding, which is a different,
    // stricter relation than `String.prototype.toLowerCase()` computes -- confirmed directly:
    // `/s/iu` matches the Latin small letter long s (`ſ`, U+017F), a real span collision, but
    // `'s'.toLowerCase() !== 'ſ'.toLowerCase()`. A conflict detector keyed on `toLowerCase()`
    // would silently miss this pair, leaving exactly the object-key-order ambiguity #125 exists
    // to reject.
    const result = runRaw({
      rules: {
        'unapproved-vocabulary': { additional: { s: ['sierra'], ſ: ['long-s'] } },
      },
    });

    const notice = result.notices.find((n) => n.code === 'rule-options-invalid');
    expect(notice?.message).toBeDefined();
    expect(notice?.detail).toEqual({ ruleId: 'unapproved-vocabulary' });
  });

  it('stays fast and correct on a large map, without exhaustively scanning every length', () => {
    // Direct call, not through a rule: constructing a document config with 600 `additional`
    // entries through the full pipeline just to exercise this one internal boundary would be
    // unwieldy for no extra coverage. `findCaseConflicts` only pays its pairwise `sameTermSpan`
    // cost within a bucket of same-code-point-length keys, bounded by
    // `EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH`. `word0`..`word599` spread across four lengths
    // (5-8 digits), each bucket comfortably under the limit, so `Foo`/`foo` (the only length-3
    // pair) still gets a real, confirmed conflict check.
    const additional: Record<string, string[]> = { Foo: ['first'], foo: ['second'] };
    for (let i = 0; i < 600; i++) additional[`word${i}`] = [`alt${i}`];

    const started = Date.now();
    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));
    const elapsedMs = Date.now() - started;

    expect(scan.conflicts).toEqual([['Foo', 'foo']]);
    expect(scan.unchecked).toEqual([]);
    expect(elapsedMs).toBeLessThan(2000);
  });

  it('rejects an oversized length bucket instead of silently passing it (Codex review)', () => {
    // Silently treating a bucket too large to check exhaustively as conflict-free was the first
    // version of this bound -- rejected on review, because that bucket could still contain a
    // genuine conflict (`Foo`/`foo` here, buried among 500 unrelated four-code-point keys) and
    // reporting "no conflict" without having actually checked is a false all-clear. This proves
    // the corrected behavior: the oversized bucket comes back as `unchecked`, not silently
    // dropped, regardless of whether it happens to contain a real conflict.
    // Every filler key is exactly 3 code points, the same length as "Foo"/"foo", so they land in
    // the one oversized bucket together: 500 filler keys ("000".."499") plus the real pair, 502
    // entries total, comfortably over `EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH` (500).
    const additional: Record<string, string[]> = { Foo: ['first'], foo: ['second'] };
    for (let i = 0; i < 500; i++) additional[String(i).padStart(3, '0')] = [`alt${i}`];

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.conflicts).toEqual([]);
    expect(scan.unchecked).toHaveLength(1);
    expect(scan.unchecked[0]?.reason).toBe('bucket-too-large');
    expect(scan.unchecked[0]?.keys).toHaveLength(502);
    expect(scan.unchecked[0]?.keys).toEqual(expect.arrayContaining(['Foo', 'foo']));
  });

  it('bounds total cost across many buckets, not just within one (Codex review)', () => {
    // The per-length bound alone does not stop an untrusted pack from keeping every bucket at
    // exactly the per-length limit and supplying arbitrarily many buckets: 50 distinct lengths,
    // 500 entries each (25,000 keys total, every individual bucket within
    // `EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH`) reproduces the adversarial shape `MAX_TOTAL_COMPARISONS`
    // exists to bound.
    const additional: Record<string, string[]> = {};
    for (let bucket = 0; bucket < 50; bucket++) {
      const prefix = 'x'.repeat(bucket);
      for (let i = 0; i < 500; i++)
        additional[`${prefix}${String(i).padStart(3, '0')}`] = [`v${i}`];
    }

    const started = Date.now();
    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));
    const elapsedMs = Date.now() - started;

    // Every one of these 25,000 keys also pays a fixed per-key self-test cost now (see the
    // "self-tests the actual termPattern shape too" test below), on top of the pairwise cost this
    // test bounds -- a real, legitimate addition, not a regression, but it moves the wall-clock
    // floor up enough that a tight ceiling flakes on a loaded or slower CI runner (observed
    // directly: comfortably under a smaller bound locally, over it on CI). The bound here exists
    // to catch a real return to unbounded O(n^2)-or-worse cost, which would take vastly longer
    // than this, not to pin a specific millisecond figure.
    expect(elapsedMs).toBeLessThan(10_000);
    // At least one bucket exceeded the total budget and came back unchecked rather than being
    // silently treated as conflict-free.
    expect(scan.unchecked.length).toBeGreaterThan(0);
    expect(scan.unchecked.some((group) => group.reason === 'total-budget-exceeded')).toBe(true);
  });

  it('reports a total-budget overflow as its own reason, not "bucket too large" (Codex review)', () => {
    // Four buckets sitting exactly at the per-length limit (500 * 499 / 2 = 124,750 comparisons
    // each) spend 499,000 of the 500,000-comparison total budget between them. A fifth, much
    // smaller bucket (50 entries, nowhere near the per-length limit) then pushes the running total
    // over budget by itself. Before distinguishing the two reasons, both this small bucket and a
    // genuinely oversized one shared one `unchecked` shape, and `reportUncheckedGroup` always
    // claimed "too many keys share this length" -- wrong for this bucket, which isn't oversized at
    // all, just the one that happened to cross a budget earlier buckets already spent most of.
    const additional: Record<string, string[]> = {};
    for (let bucket = 0; bucket < 4; bucket++) {
      const prefix = 'x'.repeat(bucket);
      for (let i = 0; i < 500; i++)
        additional[`${prefix}${String(i).padStart(3, '0')}`] = [`v${i}`];
    }
    const smallPrefix = 'x'.repeat(10);
    for (let i = 0; i < 50; i++)
      additional[`${smallPrefix}${String(i).padStart(2, '0')}`] = [`s${i}`];

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    const smallBucket = scan.unchecked.find((group) => group.keys.length === 50);
    expect(smallBucket?.reason).toBe('total-budget-exceeded');

    const notices: string[] = [];
    const ctx: IssueReporter = { addIssue: (issue) => notices.push(issue.message) };
    if (smallBucket !== undefined) reportUncheckedGroup(ctx, smallBucket, 'alternatives');
    expect(notices[0]).toContain('total comparison budget');
    expect(notices[0]).not.toContain('too many to exhaustively check');
  });

  it('bounds total cost by key length as well as comparison count (Codex review)', () => {
    // MAX_TOTAL_COMPARISONS alone assumes every comparison costs the same, but a regex match's
    // cost scales with the length of the strings it matches -- a bucket comfortably within both
    // the per-bucket limit (500) and the total pair-count budget (500,000) can still be expensive
    // if its keys are individually very long. 500 keys of 201 code points each: 124,750 pairs,
    // under every count-based limit, but 124,750 * 201 code points of matching work exceeds
    // MAX_TOTAL_COMPARISON_WORK, so this reproduces the shape the budget exists to reject rather
    // than asserting a specific measured duration that would drift from the real cost over time.
    const additional: Record<string, string[]> = {};
    for (let i = 0; i < 500; i++) {
      const key = `${String(i).padStart(3, '0')}${'x'.repeat(198)}`;
      additional[key] = [`v${i}`];
    }

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.unchecked).toHaveLength(1);
    expect(scan.unchecked[0]?.reason).toBe('total-budget-exceeded');
    expect(scan.unchecked[0]?.keys).toHaveLength(500);
  });

  it('charges the work budget for uncollapsed whitespace, not the bucketed length (Codex review)', () => {
    // codePointLength collapses a whitespace run to one unit for bucketing, matching how
    // sameTermSpan's \s+ actually treats it -- but escapeForMatching/sameTermSpan still scan every
    // raw whitespace character on each comparison, so a key built mostly of whitespace bucketed as
    // short. Charging the work budget off that collapsed length let this shape slip under it: 500
    // keys of a letter, three digits, three thousand spaces, and "x" all bucket at the same short
    // collapsed length (6), but the raw length actually scanned per comparison is over 3,000.
    const additional: Record<string, string[]> = {};
    for (let i = 0; i < 500; i++) {
      const key = `${String.fromCharCode(65 + (i % 26))}${String(i).padStart(3, '0')}${' '.repeat(3000)}x`;
      additional[key] = [`v${i}`];
    }

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.unchecked).toHaveLength(1);
    expect(scan.unchecked[0]?.reason).toBe('total-budget-exceeded');
    expect(scan.unchecked[0]?.keys).toHaveLength(500);
  });

  it('charges the work budget for untrimmed leading/trailing whitespace too (Codex review)', () => {
    // The raw-length fix above measured Array.from(item[0].trim()).length -- trimming before
    // counting hid exactly the whitespace that costs time: escapeForMatching's own .trim() call,
    // and sameTermSpan's b.trim(), each scan the full untrimmed string regardless of how much they
    // end up stripping. 500 distinct three-character keys each followed by 3,000 trailing spaces
    // all bucket at the same short trimmed length (3), so a length charge that also trims hides
    // the real per-comparison re-trim cost the same way the internal-whitespace case did above.
    const additional: Record<string, string[]> = {};
    for (let i = 0; i < 500; i++) {
      const key = `${String(i).padStart(3, '0')}${' '.repeat(3000)}`;
      additional[key] = [`v${i}`];
    }

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.unchecked).toHaveLength(1);
    expect(scan.unchecked[0]?.reason).toBe('total-budget-exceeded');
    expect(scan.unchecked[0]?.keys).toHaveLength(500);
  });

  it('degrades to unchecked instead of crashing when a key is too long to compile (Codex review)', () => {
    // sameTermSpan compiles a RegExp from each key. Neither MAX_TOTAL_COMPARISONS nor
    // MAX_TOTAL_COMPARISON_WORK catches two case-fold-equivalent keys that are each merely very
    // long: a bucket of two costs one comparison, comfortably under both budgets, yet the
    // underlying regex engine refuses to compile a pattern past its own internal size limit --
    // 50,000 code points is comfortably past that limit on the engine running this test. Uncaught,
    // that exception would escape this function, the superRefine callback calling it, and
    // safeParse itself, crashing the whole run instead of degrading to the rule-options-invalid
    // this rule is supposed to produce.
    const additional: Record<string, string[]> = {
      [`a${'x'.repeat(50_000)}`]: ['first'],
      [`A${'x'.repeat(50_000)}`]: ['second'],
    };

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.conflicts).toEqual([]);
    expect(scan.unchecked).toHaveLength(1);
    expect(scan.unchecked[0]?.reason).toBe('comparison-failed');
    expect(scan.unchecked[0]?.keys).toHaveLength(2);
  });

  it('also catches a too-long key with no peer to compare it against (Codex review)', () => {
    // The fix above only exercised a key's own compile-safety when the pairwise loop happened to
    // use it as sameTermSpan's first argument -- a key alone in its length bucket never enters
    // that loop at all (there is no second entry to compare it against), so it passed through
    // untested and unchecked, the identical crash risk with no bucket-level catch anywhere near
    // it. Every key is now self-tested up front, regardless of whether it ends up compared to
    // anything.
    const additional: Record<string, string[]> = {
      [`a${'x'.repeat(50_000)}`]: ['only'],
    };

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.conflicts).toEqual([]);
    expect(scan.unchecked).toHaveLength(1);
    expect(scan.unchecked[0]?.reason).toBe('comparison-failed');
    expect(scan.unchecked[0]?.keys).toHaveLength(1);
  });

  it('self-tests the actual termPattern shape too, not only sameTermSpan (Codex review)', () => {
    // Confirmed directly: a compiled RegExp survives construction no matter how long the pattern
    // is -- the compile step that can throw for an oversized or pathologically-shaped pattern
    // happens lazily, on first *execution* (.test()/.exec()/.matchAll()), not at `new RegExp(...)`
    // time. termPattern's lookaround-boundary shape (the one findTerm actually executes against
    // real document text) is not guaranteed to hit that lazy-compile failure at the same size as
    // sameTermSpan's anchored `^...$` shape for the same content, so self-testing only one of the
    // two shapes leaves the other's failure mode unguarded. Both shapes are executed here.
    const additional: Record<string, string[]> = {
      [`a${'x'.repeat(100_000)}`]: ['only'],
    };

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.conflicts).toEqual([]);
    expect(scan.unchecked).toHaveLength(1);
    expect(scan.unchecked[0]?.reason).toBe('comparison-failed');
  });

  it('charges the per-key self-test cost to the total budget too (Codex review)', () => {
    // MAX_TOTAL_COMPARISON_WORK weighed the pairwise scan's cost, but the fixed per-key self-test
    // (sameTermSpan and termPattern, both above) runs before that scan and was not counted at all.
    // A near-singleton bucket costs almost nothing pairwise (bucketCost is 0 for a true singleton,
    // 1 for a pair, and so on) regardless of key length, so a pack distributing many long keys
    // across many distinct lengths -- never colliding, so never bucketed together, so never
    // contributing pairwise cost -- could impose unbounded self-test work with nothing here to
    // stop it before this fix. 6,500 keys of ~2,000 code points each, spread across enough
    // distinct lengths that no bucket approaches EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH (500) or
    // MAX_TOTAL_COMPARISONS (500,000 pairs) on their own, reproduces the shape: self-test cost
    // alone accumulates enough to trip MAX_TOTAL_COMPARISON_WORK partway through.
    const additional: Record<string, string[]> = {};
    for (let i = 0; i < 6500; i++) {
      const key = `${'x'.repeat(2000)}${'q'.repeat(i % 50)}${i}`;
      additional[key] = [`v${i}`];
    }

    const scan = findCaseConflicts(additional, (a, b) => JSON.stringify(a) === JSON.stringify(b));

    expect(scan.unchecked.length).toBeGreaterThan(0);
    for (const group of scan.unchecked) expect(group.reason).toBe('total-budget-exceeded');
  });

  it('never merges keys the real matcher treats as distinct (Codex review)', () => {
    // A cheap canonicalisation broad enough to unify every case `sameTermSpan` recognises (Greek
    // final sigma, the Latin long s) is also broad enough to over-merge: ASCII `A` and fullwidth
    // `Ａ` (U+FF21) both normalize+lowercase to `a`, but `termPattern`'s actual `/iu` regex does
    // not treat them as the same letter -- confirmed directly: `/^A$/iu.test('Ａ')` is `false`.
    // An earlier version of `findCaseConflicts` used exactly that canonicalisation as its
    // grouping and would have flagged this pair, incorrectly skipping the whole rule for two
    // keys that do not actually collide.
    const scan = findCaseConflicts({ A: ['alfa'], Ａ: ['fullwidth-a'] }, (a, b) => a === b);

    expect(scan.conflicts).toEqual([]);
  });

  it('bucket differing internal whitespace runs together (Codex review)', () => {
    // `escapeForMatching` turns every whitespace run into a flexible `\s+`, matching one or more
    // characters of any length on either side, so `"foo bar"` (one space) and `"foo  bar"` (two
    // spaces) are `sameTermSpan`-equivalent -- confirmed directly -- despite differing raw
    // code-point counts. A length-based prefilter keyed on raw code points would put them in
    // different buckets and never test them against each other, silently missing exactly the
    // "object key order decides" conflict #125 exists to reject, for a multi-word phrase.
    const scan = findCaseConflicts(
      { 'foo bar': ['first'], 'foo  bar': ['second'] },
      (a, b) => JSON.stringify(a) === JSON.stringify(b),
    );

    expect(scan.conflicts).toEqual([['foo bar', 'foo  bar']]);
  });

  it('findTerm degrades to no match instead of crashing on a pathological term (Codex review)', () => {
    // findCaseConflicts's own self-test at schema-validation time cannot guarantee findTerm won't
    // still fail later at document-analysis time: the underlying regex engine's lazy-compile
    // failure threshold is sensitive to how much call stack is already in use at the point of
    // execution, and the two call sites run from different points in the call stack. findTerm
    // guards its own termPattern execution independently, rather than relying solely on that
    // earlier check, so a pathological term degrades to "no match in this sentence" instead of
    // crashing the whole analysis run.
    const doc = analyseDocument({ id: 't', format: 'markdown', text: 'Use the widget.\n' });
    const sentence = doc.sentences[0];
    if (sentence === undefined) throw new Error('expected at least one sentence');

    const pathological = `a${'x'.repeat(100_000)}`;
    expect(() => findTerm(sentence, pathological)).not.toThrow();
    expect(findTerm(sentence, pathological)).toEqual([]);
  });

  it('buildClaimingTermScanner keeps the other terms when one term is pathological', () => {
    // The joined pattern compiles lazily, inside `matchAll`, like `termPattern`'s, so one
    // pathological term fails the whole pattern. No length limit here, so the scanner builds the
    // joined pattern. It then falls back to the per-term scan, where `findTerm` drops only the
    // failing term, and it keeps the per-term scan for the next sentence.
    const scan = buildClaimingTermScanner(['widget', `a${'x'.repeat(100_000)}`], Infinity);
    expect(scan.joined).toBe(true);
    expect(scannedTerms(scan, 'Use the widget.\n')).toEqual([{ text: 'widget', termIndex: 0 }]);
    expect(scan.joined).toBe(false);
    expect(scannedTerms(scan, 'Use the widget.\n')).toEqual([{ text: 'widget', termIndex: 0 }]);
  });

  it('buildClaimingTermScanner joins a short term list', () => {
    const scan = buildClaimingTermScanner(['widget', 'pressure switch']);
    expect(scan.joined).toBe(true);
    expect(scannedTerms(scan, 'Use the widget.\n')).toEqual([{ text: 'widget', termIndex: 0 }]);
    expect(scan.joined).toBe(true);
  });

  it('buildClaimingTermScanner uses the per-term scan when the joined pattern is too long', () => {
    // One capture group per term: 66,000 terms pass the engine's capture limit, and `new RegExp`
    // would throw while the scanner is built.
    const many = Array.from({ length: 66_000 }, (_, i) => `term${i}x`);
    expect(buildClaimingTermScanner([...many, 'widget']).joined).toBe(false);

    // The limit is on the pattern's length, not on the number of terms. In V8 on Node 22, the
    // joined pattern for 500 four-word phrases overflows the stack at its first match.
    expect(buildClaimingTermScanner(phrases(500)).joined).toBe(false);

    const terms = [...many.slice(0, 2_000), 'widget', 'the widget'];
    const scan = buildClaimingTermScanner(terms);
    expect(scan.joined).toBe(false);
    expect(scannedTerms(scan, 'Use the widget.\n')).toEqual([{ text: 'widget', termIndex: 2_000 }]);
  });

  it('buildClaimingTermScanner remembers that the joined pattern failed to compile', () => {
    // The pathological term from the test above makes the compile fail on every Node version,
    // with no length limit. Count the scans that use the joined pattern: the scanner must not
    // try it again for the second sentence.
    const terms = [`a${'x'.repeat(100_000)}`, 'widget'];
    const original = RegExp.prototype[Symbol.matchAll];
    let joinedScans = 0;
    const spy = vi.spyOn(RegExp.prototype, Symbol.matchAll).mockImplementation(function (
      this: RegExp,
      text: string,
    ) {
      if (this.source.includes('(?<t1>')) joinedScans += 1;
      return original.call(this, text);
    });
    try {
      const scan = buildClaimingTermScanner(terms, Infinity);
      expect(scan.joined).toBe(true);
      expect(scannedTerms(scan, 'Use the widget.\n')).toEqual([{ text: 'widget', termIndex: 1 }]);
      expect(scan.joined).toBe(false);
      expect(scannedTerms(scan, 'Use the widget.\n')).toEqual([{ text: 'widget', termIndex: 1 }]);
      expect(joinedScans).toBe(1);
    } finally {
      spy.mockRestore();
    }
  });
});

function runDoc(config: SteAiConfigInput, text: string) {
  const resolved = resolveConfig(config);
  const doc = analyseDocument({ id: 't', format: 'markdown', text });
  return runDeterministicRules({
    doc,
    rules: deterministicRules,
    config: resolved,
    pack: provisionalRulePack,
  });
}

/**
 * An `additional` key is matched case-insensitively against the same text as the pack's own
 * dictionary entries, so a key that case-folds onto a pack term claims the same span. The pack's
 * entry used to win silently. See issue #131. The conflict is reported as a warning notice, not
 * as `rule-options-invalid`: that code skips the whole rule, which would also discard the pack's
 * entries and the rest of `additional`.
 */
describe('an "additional" key that collides with a pack term is reported (#131)', () => {
  it('warns for unapproved-vocabulary, and keeps the rule and the other entries running', () => {
    const result = runDoc(
      {
        rules: {
          'unapproved-vocabulary': { additional: { UTILISE: ['deploy'], leverage: ['use'] } },
        },
      },
      'Utilise the bracket. Leverage the bracket.\n',
    );
    const notice = result.notices.find((n) => n.code === 'additional-term-shadowed');
    expect(notice?.level).toBe('warning');
    expect(notice?.detail).toEqual({ ruleId: 'unapproved-vocabulary' });
    expect(notice?.message).toContain('"UTILISE"');
    expect(notice?.message).toContain('"utilise"');
    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(false);
    const diagnostics = result.diagnostics.filter((d) => d.ruleId === 'unapproved-vocabulary');
    // The pack's entry still applies once, and the unrelated project entry still fires.
    expect(diagnostics.map((d) => d.suggestions)).toEqual([['use'], ['use']]);
  });

  it('warns for preferred-terminology', () => {
    const result = runDoc(
      { rules: { 'preferred-terminology': { additional: { 'Web Site': 'web page' } } } },
      'Open the web site.\n',
    );
    const notice = result.notices.find((n) => n.code === 'additional-term-shadowed');
    expect(notice?.detail).toEqual({ ruleId: 'preferred-terminology' });
    expect(notice?.message).toContain('"Web Site"');
    const diagnostics = result.diagnostics.filter((d) => d.ruleId === 'preferred-terminology');
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.suggestions).toEqual(['website']);
  });

  // A whitespace variant is longer than the pack term, so before #131 the longest-first scan let
  // it win over the pack's entry. The pack's entry now wins here too, as the docs claim.
  it.each([
    [
      'unapproved-vocabulary',
      { additional: { ' utilise': ['deploy'] } },
      'Utilise the bracket.\n',
      ['use'],
    ],
    [
      'preferred-terminology',
      { additional: { 'web  site': 'portal' } },
      'Open the web site.\n',
      ['website'],
    ],
  ])(
    'lets the pack entry win over a %s key that differs only in whitespace',
    (ruleId, options, text, suggestions) => {
      const result = runDoc({ rules: { [ruleId]: options } }, text);
      const notice = result.notices.find((n) => n.code === 'additional-term-shadowed');
      expect(notice?.detail).toEqual({ ruleId });
      const diagnostics = result.diagnostics.filter((d) => d.ruleId === ruleId);
      expect(diagnostics.map((d) => d.suggestions)).toEqual([suggestions]);
    },
  );

  it('stays silent when the project entry agrees with the pack', () => {
    const result = runDoc(
      { rules: { 'unapproved-vocabulary': { additional: { UTILISE: ['use'] } } } },
      'Utilise the bracket.\n',
    );
    expect(result.notices.some((n) => n.code === 'additional-term-shadowed')).toBe(false);
    expect(result.diagnostics.filter((d) => d.ruleId === 'unapproved-vocabulary')).toHaveLength(1);
  });

  it('stays silent when `allow` disables the colliding term', () => {
    const result = runDoc(
      {
        rules: {
          'unapproved-vocabulary': { additional: { UTILISE: ['deploy'] }, allow: ['utilise'] },
        },
      },
      'Utilise the bracket.\n',
    );
    // `allow` removes every entry of that spelling, the pack's and the project's, so there is no
    // collision left to report.
    expect(result.notices.some((n) => n.code === 'additional-term-shadowed')).toBe(false);
  });

  it('`allow` also switches off the project entry of the same spelling', () => {
    const text = 'Utilise the bracket.\n';
    const without = runDoc(
      { rules: { 'unapproved-vocabulary': { additional: { UTILISE: ['deploy'] } } } },
      text,
    );
    // Control: without `allow`, the pack's entry fires and the project entry is the shadowed one.
    expect(
      without.diagnostics
        .filter((d) => d.ruleId === 'unapproved-vocabulary')
        .map((d) => d.suggestions),
    ).toEqual([['use']]);

    const withAllow = runDoc(
      {
        rules: {
          'unapproved-vocabulary': { additional: { UTILISE: ['deploy'] }, allow: ['utilise'] },
        },
      },
      text,
    );
    // Neither the pack's `use` nor the project's `deploy` is offered: both entries are off.
    expect(withAllow.diagnostics.filter((d) => d.ruleId === 'unapproved-vocabulary')).toEqual([]);
  });

  it('`allow` needs each spelling when the keys differ in whitespace', () => {
    const text = 'Utilise the bracket.\n';
    const findings = (allow: string[]) =>
      runDoc(
        { rules: { 'unapproved-vocabulary': { additional: { 'UTILISE ': ['deploy'] }, allow } } },
        text,
      ).diagnostics.filter((d) => d.ruleId === 'unapproved-vocabulary');
    // `allow` matches each spelling exactly, apart from case. The pack spelling alone leaves the
    // project entry on, so the notice tells the operator to list each spelling.
    expect(findings(['utilise']).map((d) => d.suggestions)).toEqual([['deploy']]);
    expect(findings(['utilise', 'UTILISE '])).toEqual([]);
  });

  it('stays silent for a key that does not collide with any pack term', () => {
    const result = runDoc(
      { rules: { 'unapproved-vocabulary': { additional: { leverage: ['use'] } } } },
      'Leverage the bracket.\n',
    );
    expect(result.notices.some((n) => n.code === 'additional-term-shadowed')).toBe(false);
  });
});

const pair = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ additionalKey: `Key${i}`, packTerm: `key${i}` }));

describe('shadowedTermNotice wording', () => {
  it('uses the singular verb for one entry', () => {
    const message = shadowedTermNotice('unapproved-vocabulary', pair(1))?.message;
    expect(message).toContain('skipped 1 "additional" entry that disagrees with');
  });

  it('uses the plural verb for several entries', () => {
    const message = shadowedTermNotice('unapproved-vocabulary', pair(2))?.message;
    expect(message).toContain('skipped 2 "additional" entries that disagree with');
  });

  it('reports nothing when nothing is shadowed', () => {
    expect(shadowedTermNotice('unapproved-vocabulary', [])).toBeUndefined();
  });
});

const equal = (a: string, b: string) => a === b;

// Each `sameTermSpan` confirmation builds one `RegExp`, and the fold-key index uses only regex
// literals, so the count of constructor calls is the count of confirmations. Counting them
// pins the cost without a wall-clock bound that a slow CI runner could break.
function countRegExpBuilds<R>(fn: () => R): { result: R; builds: number } {
  const original = globalThis.RegExp;
  let builds = 0;
  globalThis.RegExp = new Proxy(original, {
    construct(target, args: ConstructorParameters<RegExpConstructor>) {
      builds += 1;
      return new target(...args);
    },
  });
  try {
    return { result: fn(), builds };
  } finally {
    globalThis.RegExp = original;
  }
}

describe('splitShadowedAdditional', () => {
  it('matches through whitespace runs, trimming and full Unicode case folding', () => {
    const pack = [
      { term: 'foo bar', value: 'p' },
      { term: 's', value: 'p' },
      { term: '\u00df', value: 'p' },
      { term: 'kelvin k', value: 'p' },
    ];
    const additional: [string, string][] = [
      ['  FOO \t bar ', 'a'],
      ['\u017f', 'a'],
      ['\u1e9e', 'a'],
      ['kelvin \u212a', 'a'],
      ['unrelated', 'a'],
    ];
    const { kept, shadowed } = splitShadowedAdditional(pack, additional, equal);
    expect(shadowed.map((s) => s.additionalKey)).toEqual([
      '  FOO \t bar ',
      '\u017f',
      '\u1e9e',
      'kelvin \u212a',
    ]);
    expect(kept).toEqual([['unrelated', 'a']]);
  });

  it('keeps an agreeing entry and reports the first disagreeing pack term', () => {
    const pack = [
      { term: 'Dup', value: 'same' },
      { term: 'dup', value: 'other' },
    ];
    expect(splitShadowedAdditional(pack, [['DUP', 'same']], equal).shadowed).toEqual([
      { additionalKey: 'DUP', packTerm: 'dup' },
    ]);
    expect(
      splitShadowedAdditional([{ term: 'Dup', value: 'same' }], [['DUP', 'same']], equal).kept,
    ).toEqual([['DUP', 'same']]);
  });

  // `ß` and `ss` share a fold key but `/iu` keeps them apart, so 13 positions of either give 8,192
  // distinct terms in one bucket. Grouping that bucket pairwise cost about 33.5M regex builds.
  const foldBlowup = Array.from({ length: 8_192 }, (_, n) => ({
    term: Array.from({ length: 13 }, (_unused, bit) => (n & (1 << bit) ? '\u00df' : 'ss')).join(''),
    value: 'p',
  }));

  it('does no pack work when `additional` is empty, even for a one-bucket pack', () => {
    let packRead = false;
    const watchedPack = new Proxy(foldBlowup, {
      get(target, property, receiver) {
        packRead = true;
        return Reflect.get(target, property, receiver) as unknown;
      },
    });
    const { result, builds } = countRegExpBuilds(() =>
      splitShadowedAdditional(watchedPack, [], equal),
    );
    expect(packRead).toBe(false);
    expect(builds).toBe(0);
    expect(result).toEqual({ kept: [], shadowed: [] });
  });

  it('bounds the cost of a one-bucket pack when a key hits it', () => {
    const { result, builds } = countRegExpBuilds(() =>
      splitShadowedAdditional(
        foldBlowup,
        [
          ['S'.repeat(26), 'a'],
          ['s'.repeat(25), 'a'],
        ],
        equal,
      ),
    );
    // One confirmation: the first key hits the bucket's first member, 13 x `ss`. The second key
    // folds to no bucket, so it is never confirmed.
    expect(builds).toBe(1);
    expect(result.shadowed.map((s) => s.additionalKey)).toEqual(['S'.repeat(26)]);
    expect(result.kept).toHaveLength(1);
  });

  it('bounds total cost for a large same-length pack and many additional keys', () => {
    // 10,000 pack terms of one length against 1,000 additional keys used to compile one regex per
    // pair, 10M in all. An untrusted pack can supply `additional`.
    const pack = Array.from({ length: 10_000 }, (_, i) => ({
      term: `term${String(i).padStart(5, '0')}`,
      value: 'p',
    }));
    const additional: [string, string][] = Array.from({ length: 1_000 }, (_, i) => [
      `other${String(i).padStart(4, '0')}`,
      'a',
    ]);
    additional.push(['TERM00042', 'a'], ['Term00042', 'a']);

    const { result, builds } = countRegExpBuilds(() =>
      splitShadowedAdditional(pack, additional, equal),
    );

    // Only the two colliding keys reach a bucket, and each bucket holds one term.
    expect(builds).toBe(2);
    expect(result.kept).toHaveLength(1_000);
    expect(result.shadowed.map((s) => s.packTerm)).toEqual(['term00042', 'term00042']);
  });
});

describe('no-contractions', () => {
  const id = 'no-contractions';

  it('expands an unambiguous contraction', () => {
    const result = run("Don't remove the cover.\n");
    expect(result.quotesFor(id)).toEqual(["Don't"]);
    expect(result.forRule(id)[0]?.fix?.text).toBe('Do not');
  });

  it('matches a typographic apostrophe', () => {
    expect(run('The unit doesn’t start.\n').quotesFor(id)).toEqual(['doesn’t']);
  });

  it('reports an ambiguous contraction without a fix', () => {
    const result = run("It's ready.\n");
    expect(result.forRule(id)[0]?.fix).toBeUndefined();
    expect(result.forRule(id)[0]?.message).toContain('Ambiguous');
  });

  it('ignores contractions inside code', () => {
    expect(run("Run `don't-care --flag` now.\n").forRule(id)).toHaveLength(0);
  });
});

describe('punctuation-constraints', () => {
  const id = 'punctuation-constraints';

  it('flags a semicolon', () => {
    // `toContain` alone would also pass if the rule over-flagged every punctuation character in
    // the sentence (e.g. the trailing period too), so assert the flagged set is exactly the
    // semicolon.
    expect(run('Stop the pump; close the valve.\n').quotesFor(id)).toEqual([';']);
  });

  it('flags a slash between words but not a path', () => {
    expect(run('Use the input/output board.\n').quotesFor(id)).toContain('/');
    expect(run('Open /etc/hosts now.\n').forRule(id)).toHaveLength(0);
  });

  it('flags an exclamation mark and an ellipsis', () => {
    expect(run('Stop now!\n').quotesFor(id)).toContain('!');
    expect(run('The value is set...\n').quotesFor(id)).toContain('...');
  });

  it('ignores the dynamic-command marker in a Claude skill', () => {
    const command = '!`/bin/sh "${CLAUDE_SKILL_DIR}/scripts/prepare-review.sh"`\n';
    expect(run(command).forRule(id)).toHaveLength(0);
  });

  it('flags parentheses only inside an instruction', () => {
    expect(run('Remove the cover (see Fig. 2) now.\n').quotesFor(id)).toContain('(see Fig. 2)');
    expect(run('The cover (aluminium) is heavy.\n').quotesFor(id)).not.toContain('(aluminium)');
  });

  it('flags more commas than the limit', () => {
    const text = 'The board holds the relay, the fuse, the diode, the resistor, and the jumper.\n';
    expect(
      run(text)
        .forRule(id)
        .some((d) => d.meta?.['punctuation'] === 'commas'),
    ).toBe(true);
  });

  it('respects disabling individual checks', () => {
    // The semicolon is this sentence's only punctuation violation, so disabling it should leave
    // no diagnostics at all — a plain `not.toContain(';')` would also pass on an unrelated bug
    // that emptied every diagnostic array regardless of which check fired.
    expect(
      run('Stop the pump; close the valve.\n', {
        rules: { [id]: { forbidSemicolon: false } },
      }).forRule(id),
    ).toHaveLength(0);
  });
});

describe('no-repeated-words', () => {
  const id = 'no-repeated-words';

  it('flags and fixes a doubled word', () => {
    const result = run('Remove the the cover.\n');
    expect(result.quotesFor(id)).toEqual(['the the']);
    expect(result.forRule(id)[0]?.fix?.text).toBe('');
  });

  it('does not flag an allow-listed doubling', () => {
    expect(run('The value that that follows is set.\n').forRule(id)).toHaveLength(0);
  });

  it('refuses the fix when deleting would change negation', () => {
    const result = run('Do not not touch the busbar.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.fix).toBeUndefined();
    expect(result.forRule(id)[0]?.message).toContain('changes negation');
  });

  it('does not flag a repetition separated by punctuation', () => {
    expect(run('Stop. Stop the pump.\n').forRule(id)).toHaveLength(0);
  });
});

describe('abbreviation-introduction', () => {
  const id = 'abbreviation-introduction';
  // The bundled pack turns this rule off, so every test here turns it on.
  const runOn = (text: string, config: SteAiConfigInput = {}): RunResult =>
    run(text, {
      ...config,
      rules: { ...config.rules, [id]: { enabled: true, ...config.rules?.[id] } },
    });

  it('is off by default in the bundled pack', () => {
    expect(run('The ECU reports a fault.\n').forRule(id)).toHaveLength(0);
    expect(runOn('The ECU reports a fault.\n').quotesFor(id)).toEqual(['ECU']);
  });

  it('flags an unintroduced abbreviation once', () => {
    const result = runOn('The ECU reports a fault. The ECU then halts.\n');
    expect(result.quotesFor(id)).toEqual(['ECU']);
  });

  it('accepts either introduction form', () => {
    expect(runOn('The Engine Control Unit (ECU) reports a fault.\n').forRule(id)).toHaveLength(0);
    expect(runOn('The ECU (Engine Control Unit) reports a fault.\n').forRule(id)).toHaveLength(0);
  });

  it('ignores well-known abbreviations and honours configuration', () => {
    expect(runOn('The API returns JSON over HTTPS.\n').forRule(id)).toHaveLength(0);
    expect(
      runOn('The ECU halts.\n', { rules: { [id]: { additionalWellKnown: ['ECU'] } } }).forRule(id),
    ).toHaveLength(0);
  });

  it('does not flag abbreviations that are inside protected content', () => {
    expect(runOn('Set `ECU_MODE` to 1.\n').forRule(id)).toHaveLength(0);
  });

  it('does not flag SQL keyword tokens used bare in prose with no config context', () => {
    const result = runOn(
      'Run VACUUM to reclaim space. Then run ANALYZE and PRAGMA integrity_check.\n',
    );
    expect(result.forRule(id)).toHaveLength(0);
  });

  it('does not flag a config-value token inside a quoted mid-sentence literal', () => {
    const result = runOn(
      'Unless running in "auto_vacuum=FULL" mode, the database keeps free pages.\n',
    );
    expect(result.forRule(id)).toHaveLength(0);
  });

  it('does not flag a config-value token inside an unquoted mid-sentence assignment', () => {
    expect(runOn('Set PRAGMA secure_delete=ON.\n').forRule(id)).toHaveLength(0);
  });

  it('does not flag RFC or FIPS used as a citation number', () => {
    // Note: the original bug report's sample sentence for RFC also contained "URI", a
    // genuinely unintroduced abbreviation unrelated to this fix, which would fail this
    // assertion for reasons that have nothing to do with citation-number handling — reworded
    // to isolate the citation-number behaviour under test.
    expect(runOn('See RFC 3986 for grammar rules.\n').forRule(id)).toHaveLength(0);
    expect(runOn('Enable FIPS 140-2 mode.\n').forRule(id)).toHaveLength(0);
  });

  it('does not flag a bare token corroborated by an identifier-shaped occurrence elsewhere in the document', () => {
    const result = runOn(
      'Set LLVM_ENABLE_PROJECTS to configure the build. Building LLVM from source takes a while.\n',
    );
    expect(result.forRule(id)).toHaveLength(0);
  });

  it('does not flag a bare token corroborated by a config-fragment occurrence elsewhere in the document', () => {
    const result = runOn(
      'Set journal_mode=WAL for better concurrency. WAL reduces write contention.\n',
    );
    expect(result.forRule(id)).toHaveLength(0);
  });

  it('still flags a genuinely fabricated, uncorroborated all-caps token', () => {
    const result = runOn('The ZQX module failed during startup.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.meta?.['abbreviation']).toBe('ZQX');
  });

  // Table-cell prose is treated identically to ordinary prose by the protected-region layer
  // (see test/unit/protected-regions.test.ts's 'protects table pipes but keeps cell prose
  // visible'), so this case is closed by the same config-fragment/corroboration mechanism as
  // the mid-sentence FULL/ON cases above, not by any table-specific logic.
  it('does not flag a false-positive token inside a markdown table cell', () => {
    const result = runOn('| Option | Value |\n| --- | --- |\n| Mode | auto_vacuum=FULL |\n');
    expect(result.forRule(id)).toHaveLength(0);
  });

  // `minLength`/`maxLength` are interpolated into a `{min,max}` regular-expression quantifier, so
  // an inverted pair is a regex syntax error rather than a merely useless setting. Each bound
  // satisfies its own range, so before the cross-field check the options parsed and the rule then
  // threw inside `run`, aborting analysis of the whole document (issue #6). The pair is now
  // rejected at parse time, which is the path the runner already handles.
  it('rejects an inverted minLength/maxLength pair at parse time instead of throwing', () => {
    const resolved = resolveConfig({
      rules: { [id]: { enabled: true, minLength: 8, maxLength: 3 } },
    });
    // The document also violates `unapproved-vocabulary`, so the run's completion is observable
    // rather than merely uneventful.
    const doc = analyseDocument({
      id: 't',
      format: 'markdown',
      text: 'Utilise the ABCDEFGH module.\n',
    });

    const result = runDeterministicRules({
      doc,
      rules: deterministicRules,
      config: resolved,
      pack: provisionalRulePack,
    });

    const notice = result.notices.find(
      (n) => n.code === 'rule-options-invalid' && n.detail?.['ruleId'] === id,
    );
    expect(notice).toBeDefined();
    expect(notice?.level).toBe('error');
    expect(notice?.message).toContain('maxLength');
    // Only this rule is skipped; the rest of the run still reports.
    expect(result.diagnostics.filter((d) => d.ruleId === id)).toHaveLength(0);
    expect(result.diagnostics.some((d) => d.ruleId === 'unapproved-vocabulary')).toBe(true);
  });

  it('accepts minLength equal to maxLength', () => {
    const result = runOn('The ZQX module failed. The ZQXY module also failed.\n', {
      rules: { [id]: { minLength: 3, maxLength: 3 } },
    });
    expect(result.quotesFor(id)).toEqual(['ZQX']);
  });
});

describe('number-unit-format', () => {
  const id = 'number-unit-format';

  it('flags a missing space between number and unit and never offers a fix', () => {
    const result = run('Torque the bolt to 25Nm now.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.fix).toBeUndefined();
    expect(result.forRule(id)[0]?.suggestions).toEqual(['25 Nm']);
  });

  it('accepts a correctly spaced quantity', () => {
    expect(run('Torque the bolt to 25 Nm now.\n').forRule(id)).toHaveLength(0);
  });

  it('does not require a space before a percent sign', () => {
    expect(run('Charge to 80% now.\n').forRule(id)).toHaveLength(0);
  });

  it('flags a decimal comma', () => {
    const result = run('Set the gap to 0,5 mm now.\n');
    expect(result.forRule(id).some((d) => d.meta?.['issue'] === 'decimal-comma')).toBe(true);
  });

  it('can require the opposite spacing convention', () => {
    const result = run('Torque the bolt to 25 Nm now.\n', {
      rules: { [id]: { unitSpacing: 'forbidden' } },
    });
    expect(result.forRule(id)).toHaveLength(1);
  });

  // A decimal separator is not a unit. The fractional part of a bare number used to satisfy the
  // unit capture, which reported `3.11` as `3` + `.11` and suggested `3 .11`. See issue #141.
  it.each([
    ['a two-segment version', 'Install Python 3.11 first.\n'],
    ['a bare decimal', 'Use version 5.6 of the tool.\n'],
    ['a three-segment version', 'Install release 1.2.3 now.\n'],
    // The next three are the corpus false positives that docs/provisional-rules.md listed as a
    // known limit of this rule. They pin the removal of that row.
    ['a documented corpus version', 'Upgrade CMake to 3.20.5 now.\n'],
    ['a documented corpus build number', 'Use Apache 2.4.64 now.\n'],
    ['a documented regulatory citation', 'Read clause 1910.132 first.\n'],
  ])('accepts %s with no unit after it', (_label, text) => {
    expect(run(text).forRule(id)).toHaveLength(0);
  });

  it('still flags a missing space when a real unit follows a decimal', () => {
    const result = run('The file is 5.6MB in size.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.suggestions).toEqual(['5.6 MB']);
  });

  it('accepts a correctly spaced decimal quantity', () => {
    expect(run('The file is 5.6 MB in size.\n').forRule(id)).toHaveLength(0);
  });

  // A hyphen between digits is a date, a version segment or a range, never a unit. The unit used
  // to start at the hyphen, which reported `2021-06` as `2021` + `-06` and suggested `2021 -06`.
  // See issue #148. A range's own trailing unit stays checked: see the next test.
  it.each([
    ['a hyphenated year-month date', 'The release shipped in 2021-06 without issue.\n'],
    ['a spaced hyphen range with a unit', 'The range is 5-10 mm wide here.\n'],
    ['a hyphen range with no unit', 'Read grade 8-10 material first.\n'],
    ['an en dash range', 'Read pages 21\u201326 first.\n'],
    ['a version with a pre-release suffix', 'Install 1.2.3-beta now.\n'],
  ])('accepts %s with no unit after the hyphen', (_label, text) => {
    expect(run(text).forRule(id)).toHaveLength(0);
  });

  it('still checks the spacing of the unit that follows a range', () => {
    const result = run('The range is 5-10mm wide here.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.suggestions).toEqual(['-10 mm']);
  });

  // With a decimal end the range and the quantity are one protected region (`5-10.5mm`), so the
  // leading-dash exclusion used to hide the missing space. The unit after the range is checked.
  it.each([
    ['a hyphen range with a decimal end', 'The range is 5-10.5mm wide here.\n', ['5-10.5 mm']],
    [
      'an en dash range with a decimal end',
      'The range is 5\u201310.5mm wide here.\n',
      ['5\u201310.5 mm'],
    ],
    ['a range with two decimal ends', 'The range is 5.5-10.5mm wide here.\n', ['5.5-10.5 mm']],
    ['a negative quantity', 'The offset is -5mm here.\n', ['-5 mm']],
  ])('flags a missing space after %s', (_label, text, suggestions) => {
    const found = run(text).forRule(id);
    expect(found).toHaveLength(1);
    expect(found[0]?.suggestions).toEqual(suggestions);
  });

  it.each([
    ['a spaced en dash range with a unit', 'The range is 5\u201310 mm wide here.\n'],
    ['a spaced range with a decimal end', 'The range is 5-10.5 mm wide here.\n'],
    ['an en dash range with no unit', 'Read steps 2\u20136 first.\n'],
    ['a full date', 'It shipped on 2021-06-15 without issue.\n'],
    ['a hyphenated number and word', 'Use the 10-mm socket here.\n'],
    ['a version with a numbered pre-release', 'Install 1.2.3-beta2 now.\n'],
    ['a spaced negative quantity', 'The offset is -5 mm here.\n'],
  ])('accepts %s', (_label, text) => {
    expect(run(text).forRule(id)).toHaveLength(0);
  });

  it('still flags a missing space on a unit after a plain number', () => {
    const result = run('Torque the bolt to 25Nm now.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.suggestions).toEqual(['25 Nm']);
  });

  // The exclusion covers `,` as well as `.`, and only this case pins the comma half of it. Drop the
  // comma from the class and `61,608` reads as `61` + `,608`, which suggests `61 ,608`. The decimal
  // comma is still reported, so the assertion names the one diagnostic that belongs here rather
  // than counting them.
  it('does not read a thousands separator as a unit', () => {
    const result = run('The study classified 61,608 stories.\n');
    expect(result.forRule(id).map((d) => d.meta?.['issue'])).toEqual(['decimal-comma']);
  });
});

describe('list-instruction-structure', () => {
  const id = 'list-instruction-structure';

  it('flags inconsistent terminal punctuation across sibling items', () => {
    const text = '- Remove the cover.\n- Remove the filter.\n- Install the new filter\n';
    expect(
      run(text)
        .forRule(id)
        .some((d) => d.meta?.['issue'] === 'terminal-punctuation'),
    ).toBe(true);
  });

  it('accepts a consistently punctuated list', () => {
    const text = '- Remove the cover.\n- Remove the filter.\n- Install the new filter.\n';
    expect(run(text).forRule(id)).toHaveLength(0);
  });

  it('flags a numbered step that contains more sentences than the limit', () => {
    const text = '1. Remove the cover. Then remove the filter.\n2. Install the new filter.\n';
    expect(
      run(text)
        .forRule(id)
        .some((d) => d.message.includes('sentences')),
    ).toBe(true);
  });

  it('flags inconsistent initial capitalisation', () => {
    const text = '- Remove the cover.\n- Remove the filter.\n- install the new filter.\n';
    expect(
      run(text)
        .forRule(id)
        .some((d) => d.meta?.['issue'] === 'initial-capital'),
    ).toBe(true);
  });
});

describe('one-instruction-per-sentence', () => {
  const id = 'one-instruction-per-sentence';

  it('flags two imperatives joined by "and"', () => {
    const result = run('Remove the cover and install the new filter.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.category).toBe('deterministic-violation');
  });

  it('flags "and then"', () => {
    expect(run('Loosen the clamp and then remove the sensor.\n').forRule(id)).toHaveLength(1);
  });

  it('does not flag one action on two objects', () => {
    expect(run('Remove the cover and the filter.\n').forRule(id)).toHaveLength(0);
  });

  it('does not flag descriptive prose', () => {
    expect(run('The unit reads the sensor and writes the value.\n').forRule(id)).toHaveLength(0);
  });

  it('emits review-required for a comma-joined clause when adjudication is off', () => {
    const result = run('Remove the cover, install the new filter.\n', {
      rules: { [id]: { adjudicate: false } },
    });
    expect(result.forRule(id).map((d) => d.category)).toEqual(['review-required']);
  });

  it('drops review-required diagnostics when the policy disables them', () => {
    const result = run('Remove the cover, install the new filter.\n', {
      rules: { [id]: { adjudicate: false } },
      diagnostics: { reportReviewRequired: false },
    });
    expect(result.forRule(id)).toHaveLength(0);
  });

  it('flags two imperatives joined by "and" using a verb the old hardcoded list never enumerated', () => {
    // Neither "wipe" nor "trim" is in `IMPERATIVE_VERBS` (src/core/imperative-verbs.ts). This is
    // recall from `compromise`'s grammatical tagging, not parity with the closed list.
    const result = run('Wipe the sensor lens and trim the excess cable.\n');
    expect(result.forRule(id)).toHaveLength(1);
    expect(result.forRule(id)[0]?.category).toBe('deterministic-violation');
  });

  it('honours a configuration-local verb after a conjunction', () => {
    const result = run('Install the driver and reticulate the splines.\n', {
      extraImperativeVerbs: ['reticulate'],
    });
    expect(result.forRule(id)).toHaveLength(1);
  });

  it.each(['Replace the gasket and seal.\n', 'Check the pump and record sheet.\n'])(
    'does not report a noun that is also a lexicon verb as a second action: %s',
    (text) => {
      const result = run(text, { rules: { [id]: { adjudicate: false } } });
      // The lexicon cannot tell the noun from the verb, so a reviewer decides.
      expect(result.forRule(id).map((d) => d.category)).toEqual(['review-required']);
      expect(run(text).forRule(id)).toHaveLength(0);
      expect(run(text).candidates.filter((c) => c.ruleId === id)).toHaveLength(1);
    },
  );

  it.each([
    'Open the valve and remove the cap.\n',
    'Remove the cover and install it.\n',
    'Install `pkg` and configure `pkg-config`.\n',
    'Configure and build LLVM and Clang.\n',
    // A particle, an adverb or a spelled-out number after the second verb also shows a verb.
    // Base 1b64e3e reports each of these as a violation, before the object check existed.
    'Remove the cover and turn off the power.\n',
    'Remove the cover and set up the jig.\n',
    'Loosen the bolt and lift up the cover.\n',
    'Install the driver and restart quickly.\n',
    'Disconnect the cable and remove two screws.\n',
    'Remove the cover and remove several screws.\n',
  ])('still reports a second action that takes an object: %s', (text) => {
    const result = run(text);
    expect(result.forRule(id).map((d) => d.category)).toEqual(['deterministic-violation']);
    const quiet = run(text, { diagnostics: { reportReviewRequired: false } });
    expect(quiet.forRule(id).map((d) => d.category)).toEqual(['deterministic-violation']);
  });

  it('does not flag an inflected third-person verb inside a descriptive relative clause', () => {
    // `compromise` tags a finite third-person verb such as "sends" as `Verb`+`PresentTense`
    // without `Infinitive`, so it does not open a second imperative clause.
    const result = run('Install the agent, which logs events and sends reports.\n');
    expect(result.forRule(id)).toHaveLength(0);
  });
});

describe('candidate rules never assert violations', () => {
  it('passive-voice-candidate emits review-required, not a violation', () => {
    const result = run('The filter must be replaced every 500 hours.\n', {
      rules: { 'passive-voice-candidate': { adjudicate: false } },
    });
    const passive = result.forRule('passive-voice-candidate');
    expect(passive).toHaveLength(1);
    expect(result.text.slice(passive[0]?.range.start, passive[0]?.range.end)).toBe('be replaced');
    expect(passive.every((d) => d.category === 'review-required')).toBe(true);
  });

  it('passive-voice-candidate can require an explicit agent', () => {
    const withAgent = run('The bolts are tightened by the technician.\n', {
      rules: { 'passive-voice-candidate': { adjudicate: false, requireByAgent: true } },
    });
    const withoutAgent = run('The drain valve is closed.\n', {
      rules: { 'passive-voice-candidate': { adjudicate: false, requireByAgent: true } },
    });
    expect(withAgent.forRule('passive-voice-candidate').length).toBe(1);
    expect(withoutAgent.forRule('passive-voice-candidate')).toHaveLength(0);
  });

  it('passive-voice-candidate still catches an ordinary irregular participle from the old list', () => {
    // "known" is in the irregular `PARTICIPLES` list, and wink-nlp tags it VERB here.
    const result = run('The value is known.\n', {
      rules: { 'passive-voice-candidate': { adjudicate: false } },
    });
    const passive = result.forRule('passive-voice-candidate');
    expect(passive).toHaveLength(1);
    expect(result.text.slice(passive[0]?.range.start, passive[0]?.range.end)).toBe('is known');
  });

  it('passive-voice-candidate does not flag the adjectival case the corpus reviewer named', () => {
    // "is disabled" in this shape ("By default X is disabled") is the corpus's own example of a
    // configuration-state reading, not a passive action (httpd-mod-ssl-directive-config.json).
    // wink-nlp tags "disabled" ADJ here, so the tag-conditioned check emits no candidate.
    const result = run('By default the SSL Engine is disabled.\n', {
      rules: { 'passive-voice-candidate': { adjudicate: false } },
    });
    expect(result.forRule('passive-voice-candidate')).toHaveLength(0);
  });

  it('passes only the participle, not an intervening adverb, to semantic review', () => {
    const result = run('The cable is quickly removed from the port.\n', {
      rules: { 'passive-voice-candidate': { adjudicate: true } },
    });
    const candidate = result.candidates.find((item) => item.ruleId === 'passive-voice-candidate');
    expect(candidate?.payload['participle']).toBe('removed');
    expect(candidate?.payload['construction']).toBe('is quickly removed');
  });

  it('noun-cluster-candidate flags a long run of content words', () => {
    const result = run('Check the engine oil pressure warning lamp test procedure.\n', {
      rules: { 'noun-cluster-candidate': { adjudicate: false } },
    });
    const clusters = result.forRule('noun-cluster-candidate');
    expect(clusters).toHaveLength(1);
    expect(result.text.slice(clusters[0]?.range.start, clusters[0]?.range.end)).toBe(
      'engine oil pressure warning lamp test procedure',
    );
  });

  it('noun-cluster-candidate leaves a short cluster alone', () => {
    expect(
      run('Check the oil pressure lamp.\n', {
        rules: { 'noun-cluster-candidate': { adjudicate: false } },
      }).forRule('noun-cluster-candidate'),
    ).toHaveLength(0);
  });

  it('noun-cluster-candidate still breaks a run on "no", which compromise mistags as Expression', () => {
    // `compromise` tags "no" as `Expression` in ordinary sentence context, so `isFunctionWord`
    // must still catch it through the closed-class list, not through the tag alone.
    const result = run('Check the engine has no oil pressure warning lamp fault today.\n', {
      rules: { 'noun-cluster-candidate': { adjudicate: false } },
    });
    const clusters = result.forRule('noun-cluster-candidate');
    expect(clusters.length).toBeGreaterThan(0);
    for (const cluster of clusters) {
      const text = result.text.slice(cluster.range.start, cluster.range.end);
      expect(text.toLowerCase().split(/\s+/)).not.toContain('no');
    }
  });

  it('ambiguous-pronoun-candidate flags a bare demonstrative subject', () => {
    const result = run('The pump runs for ten seconds. This prevents cavitation.\n', {
      rules: { 'ambiguous-pronoun-candidate': { adjudicate: false } },
    });
    const quotes = result.quotesFor('ambiguous-pronoun-candidate');
    expect(quotes).toContain('This');
  });

  it.each([true, false])(
    'ambiguous-pronoun-candidate counts the antecedents of a bare demonstrative (adjudicate %s)',
    (adjudicate) => {
      // The count goes to the evaluator and into the diagnostic, even though a bare demonstrative
      // is reported without it. Counting only for `it`, `they` and `them` reported 0 here.
      const text = 'The pump drives the valve and the filter. This prevents cavitation.\n';
      const result = run(text, { rules: { 'ambiguous-pronoun-candidate': { adjudicate } } });
      const counts = adjudicate
        ? result.candidates
            .filter((c) => c.ruleId === 'ambiguous-pronoun-candidate')
            .map((c) => {
              const found = c.payload['possibleAntecedents'];
              return Array.isArray(found) ? found.length : undefined;
            })
        : result.forRule('ambiguous-pronoun-candidate').map((d) => d.meta?.['antecedents']);
      expect(counts).toHaveLength(1);
      expect(counts[0]).toBeGreaterThan(0);
    },
  );

  it('ambiguous-pronoun-candidate flags a pronoun with several antecedents', () => {
    const result = run('Connect the sensor to the controller. It must be earthed.\n', {
      rules: { 'ambiguous-pronoun-candidate': { adjudicate: false } },
    });
    expect(result.quotesFor('ambiguous-pronoun-candidate')).toContain('It');
  });
});

describe('runner invariants', () => {
  it('a disabled rule produces nothing', () => {
    expect(
      run('Utilise the bracket.\n', {
        rules: { 'unapproved-vocabulary': { enabled: false } },
      }).forRule('unapproved-vocabulary'),
    ).toHaveLength(0);
  });

  it('a severity override is applied', () => {
    const result = run('Utilise the bracket.\n', {
      rules: { 'unapproved-vocabulary': { severity: 'info' } },
    });
    expect(result.forRule('unapproved-vocabulary')[0]?.severity).toBe('info');
  });

  it('invalid rule options skip the rule and produce a notice instead of throwing', () => {
    const resolved = resolveConfig({
      rules: { 'sentence-length-procedural': { maxGradeLevel: -5 } },
    });
    const doc = analyseDocument({ id: 't', format: 'markdown', text: 'Remove it.\n' });
    const result = runDeterministicRules({
      doc,
      rules: deterministicRules,
      config: resolved,
      pack: provisionalRulePack,
    });
    expect(result.notices.some((n) => n.code === 'rule-options-invalid')).toBe(true);
  });

  it('output ordering is stable across runs', () => {
    const text = "Prior to the test, don't utilise the the old bracket; stop now!\n";
    const a = run(text).diagnostics.map((d) => `${d.range.start}:${d.ruleId}`);
    const b = run(text).diagnostics.map((d) => `${d.range.start}:${d.ruleId}`);
    expect(a).toEqual(b);
    expect(a).toEqual(a.toSorted((x, y) => Number(x.split(':')[0]) - Number(y.split(':')[0])));
  });

  it('every diagnostic range points at exactly the flagged substring, not a shifted one', () => {
    // A `>0`-length check alone is satisfied even by a range shifted by a fixed offset (wrong
    // start/end, but still non-empty), so this asserts the sliced text equals the exact expected
    // substring for every diagnostic the sentence produces.
    const text = "Prior to installation, don't utilise the the old bracket; stop now!\n";
    expect(run(text).diagnostics.map((d) => text.slice(d.range.start, d.range.end))).toEqual([
      'Prior to',
      "don't",
      'utilise',
      'the the',
      ';',
      '!',
    ]);
  });

  it('every shipped rule declares provisional status', () => {
    expect(deterministicRules.every((r) => r.meta.status === 'provisional')).toBe(true);
  });

  it('every shipped rule accepts an empty options object', () => {
    for (const rule of deterministicRules) {
      expect(rule.optionsSchema.safeParse({}).success, rule.meta.id).toBe(true);
    }
  });

  it('rule ids are unique', () => {
    const ids = deterministicRules.map((r) => r.meta.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe('plain-text documents', () => {
  it('analyses plain text without markdown structure rules', () => {
    const result = run('Utilise the bracket.\n\nDo not touch the busbar.\n', {}, 'text');
    expect(result.quotesFor('unapproved-vocabulary')).toEqual(['Utilise']);
  });
});

interface ScanResult {
  readonly text: string;
  readonly start: number;
  readonly end: number;
  readonly termIndex: number;
}

const byStart = (a: ScanResult, b: ScanResult) => a.start - b.start;

/**
 * The former vocabulary algorithm, kept as the oracle for `buildClaimingTermScanner`. For each term
 * in priority order, take every `findTerm` match. Keep a match only when no kept match overlaps it.
 */
function nestedTermLoop(sentence: Sentence, terms: readonly string[]): ScanResult[] {
  const claimed: { start: number; end: number }[] = [];
  const out: ScanResult[] = [];
  for (const [termIndex, term] of terms.entries()) {
    for (const match of findTerm(sentence, term)) {
      if (claimed.some((r) => match.range.start < r.end && r.start < match.range.end)) continue;
      claimed.push(match.range);
      out.push({ text: match.text, ...match.range, termIndex });
    }
  }
  return out.toSorted(byStart);
}

/** The oracle result and the scanner result for every sentence of `text`. */
function scannerAgainstOracle(text: string, terms: readonly string[]) {
  const doc = analyseDocument({ id: 't', format: 'text', text });
  return doc.sentences.map((sentence) => ({
    label: `${JSON.stringify(terms)} on "${text}"`,
    expected: nestedTermLoop(sentence, terms),
    actual: buildClaimingTermScanner(terms)(sentence)
      .map((m) => ({ text: m.text, ...m.range, termIndex: m.termIndex }))
      .toSorted(byStart),
  }));
}

/** mulberry32: a seeded 32-bit generator. `Math.imul` keeps every step exact. */
function seededRandom(initial: number): () => number {
  let seed = initial;
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe('buildClaimingTermScanner equals the former nested term loop', () => {
  it('keeps a lower-priority term at a start where a dropped term also matches', () => {
    for (const { label, expected, actual } of scannerAgainstOracle('main valve cover', [
      'valve cover',
      'main valve',
      'main',
    ])) {
      expect(actual, label).toEqual(expected);
      expect(actual.map((m) => m.text)).toContain('main');
    }
  });

  it('skips overlapping repeats of one term, as findTerm does', () => {
    const results = [
      ...scannerAgainstOracle('x a a a', ['x a', 'a a']),
      ...scannerAgainstOracle('a a a a a', ['a a']),
    ];
    for (const { label, expected, actual } of results) expect(actual, label).toEqual(expected);
  });

  it('agrees on seeded random term sets', () => {
    const random = seededRandom(0x5eed);
    const vocabulary = ['a', 'b', 'c', 'main'];
    const word = () => vocabulary[Math.floor(random() * vocabulary.length)] ?? 'a';
    const words = (count: number) => Array.from({ length: count }, word).join(' ');
    let compared = 0;
    for (let trial = 0; trial < 1000; trial += 1) {
      const terms = [
        ...new Set(
          Array.from({ length: 1 + Math.floor(random() * 5) }, () =>
            words(1 + Math.floor(random() * 3)),
          ),
        ),
      ];
      const text = words(3 + Math.floor(random() * 8));
      for (const { label, expected, actual } of scannerAgainstOracle(text, terms)) {
        expect(actual, label).toEqual(expected);
        compared += 1;
      }
    }
    expect(compared).toBe(1000);
  });
});
