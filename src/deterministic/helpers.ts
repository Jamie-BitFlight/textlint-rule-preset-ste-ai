import { proseWords } from '../core/document.js';
import type { RunNotice, Sentence, SourceRange, TextBlock, Word } from '../core/types.js';

/**
 * Unicode bidirectional-control code points: the ones actually capable of reordering how
 * surrounding text visually renders (the Trojan Source attack class), rather than every character
 * Unicode classifies as "format" (`\p{Cf}`). Listed explicitly rather than derived from a broader
 * property, because `\p{Cf}` also contains characters with a real, local effect on the word they
 * sit inside — ZWJ (U+200D, joins emoji into one glyph), ZWNJ (U+200C, controls letter-joining in
 * Persian/Arabic script), soft hyphen — none of which move *surrounding* text the way a bidi
 * override does. `stripUnsafeCharacters` (below) used to strip the whole `\p{Cf}` category and, in
 * doing so, mangled exactly that class of legitimate rule-pack replacement text (confirmed
 * directly: stripping ZWJ from `👩‍🔧` produces `👩🔧`, a different emoji).
 *
 * ALM, LRM, RLM (U+061C, U+200E, U+200F): directional marks with no visible glyph of their own.
 * LRE/RLE/PDF/LRO/RLO (U+202A–U+202E) and LRI/RLI/FSI/PDI (U+2066–U+2069): the embedding, override
 * and isolate controls.
 */
const BIDI_CONTROL_CHARS = /[\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu;

/**
 * Remove characters that make a supplier-controlled string actively dangerous once it is
 * interpolated into rendered output (a diagnostic `message`, a fix `rationale`) or written into a
 * document (a fix's actual replacement text) — not merely unusual-looking ones.
 *
 * Rule-pack text fields such as `preferred.to`, `unapproved.alternatives` and `note` carry no
 * format constraint in `src/rule-pack/schema.ts`. Unlike `metadata.id` (`src/core/rule-pack-id.ts`),
 * free display text cannot be reduced to an allowed character set without breaking legitimate
 * non-English terms, so this strips categories of character rather than a fixed list — closing the
 * class the way the id allowlist does, instead of chasing individual characters. Removed outright:
 * `\p{Cc}` (C0/C1 controls) and {@link BIDI_CONTROL_CHARS} (bidirectional overrides and
 * embeddings) — both of which can rewrite how surrounding terminal or log output reads, or reorder
 * text around it. `\p{Zl}`/`\p{Zp}` (U+2028/U+2029, the two Unicode line/paragraph separators) need
 * no separate removal step of their own: both are already members of
 * {@link WHITESPACE_SHAPED_CONTROLS} below, so the whitespace-run step normalises or drops them the
 * same way it does any other line-break-shaped control. General Unicode format characters (`\p{Cf}`)
 * outside that explicit list are left alone: a real word or replacement can legitimately need one.
 *
 * The whitespace-shaped members of those categories — tab, newline, CR, vertical tab, form feed,
 * NEL (U+0085, a C1 control that is also a line break), and the two Unicode line/paragraph
 * separators — are normalised to an ordinary space rather than deleted outright, and normalised
 * *after* the rest of the category (and bidi controls) are stripped outright, not before --
 * see the ordering note on {@link stripUnsafeCharacters}'s whitespace-run comment below for
 * why. This sanitizer runs on the actual replacement
 * text a fix writes into a document, not just display strings (`sanitizeQuotedValue`'s doc comment
 * on `note` is the display-only exception, not the rule) — so a legitimately schema-permitted pack
 * value like `sign\tin` or `do\nnot` deleting straight to `signin`/`donot` would silently glue two
 * words together, corrupting the actual suggestion and fix. Every other control character in these
 * categories has no legitimate word-internal role, so it is still deleted rather than replaced.
 *
 * Matched and collapsed as a whole run, not one character at a time, and the run itself spans any
 * ordinary space characters immediately touching a control, not only the controls themselves --
 * four gaps in an earlier version, all confirmed directly by Codex's review on this PR:
 *
 * - A conventional multi-character line break like `\r\n` is two of these controls back to
 *   back; replacing each independently produced `sign  in` (two spaces) for `sign\r\nin`
 *   instead of one.
 * - Indentation around a line break (`sign \r\n in`) left the *adjacent* ordinary spaces
 *   untouched, since they are not themselves one of these controls, producing `sign   in`
 *   (three spaces) instead of one.
 * - A run touching either end of the *whole replacement string* was still collapsed to a space
 *   rather than dropped, even though there is no word on that side to separate from:
 *   `stripUnsafeCharacters('\nfoo')` produced `' foo'`, a stray leading space that becomes a
 *   double space once substituted next to the document's own existing separator.
 * - The boundary check above ran against the *original* string, before the other two
 *   `.replace()` steps below had removed anything else that was going to disappear entirely --
 *   `stripUnsafeCharacters('\b\nfoo')` (backspace, then newline) saw the newline run at
 *   offset 1, not touching either end of the *original* string, so it collapsed to a space
 *   rather than nothing; only afterwards did the next step delete the backspace, leaving that
 *   space stranded at the true start of the final string, the identical bug in a different
 *   guise. This is why the two entirely-deleting steps now run *before* the whitespace-run
 *   step below, and why that step's boundary check reads the *live* string each `.replace()`
 *   callback receives as its third argument, not this function's original `text` parameter:
 *   by the time it runs, every character that is going to vanish already has, so "touches the
 *   boundary" means the same thing here as it will in the final result.
 *
 * {@link WHITESPACE_RUN_TOUCHING_CONTROL} matches the broader run (controls and ordinary
 * spaces both); the replacer only touches a matched run that actually contains a control
 * character (per {@link WHITESPACE_SHAPED_CONTROLS}), leaving a run of *only* ordinary spaces --
 * legitimate, pack-authored text with no control character in it at all -- untouched. A
 * control-bearing run touching either end of the whole string collapses to nothing; one that
 * doesn't collapses to a single space.
 */
const WHITESPACE_SHAPED_CONTROLS = /[\t\n\v\f\r\u0085\u2028\u2029]/u;
const WHITESPACE_RUN_TOUCHING_CONTROL = /[ \t\n\v\f\r\u0085\u2028\u2029]+/gu;

/**
 * `\p{Cc}` characters that are not {@link WHITESPACE_SHAPED_CONTROLS} -- the ones with no
 * word-internal role at all, stripped outright rather than normalised to a space. Excluded via
 * a negative lookahead rather than a character-class subtraction, which JS regex does not
 * support directly.
 */
const NON_WHITESPACE_CC = /(?![\t\n\v\f\r\u0085])[\p{Cc}]/gu;

export function stripUnsafeCharacters(text: string): string {
  return text
    .replace(BIDI_CONTROL_CHARS, '')
    .replace(NON_WHITESPACE_CC, '')
    .replace(WHITESPACE_RUN_TOUCHING_CONTROL, (run, offset, liveText) => {
      if (!WHITESPACE_SHAPED_CONTROLS.test(run)) return run;
      const atBoundary = offset === 0 || offset + run.length === liveText.length;
      return atBoundary ? '' : ' ';
    });
}

/**
 * Whether `text` has at least one visible character, rather than only whitespace and/or code
 * points Unicode itself designates as invisible by default.
 *
 * `stripUnsafeCharacters` intentionally leaves `\p{Cf}` (ZWJ, ZWNJ, soft hyphen, ...) alone — it
 * can have a real, local effect on the word it sits inside (its own doc comment covers ZWJ joining
 * an emoji sequence into one glyph, ZWNJ controlling Persian/Arabic letter-joining) — but a
 * replacement made of *nothing but* such characters, with no visible base character for any of
 * them to modify, renders as nothing. This first shipped checking only `\p{Cf}`, and a follow-up
 * round of the same review found that an equally invisible-on-its-own character can sit outside
 * that category — confirmed directly, a variation selector (U+FE0F) is general category `Mn`, not
 * `Cf`, and a combining grapheme joiner (U+034F) likewise, so a `\p{Cf}` exclusion alone let either
 * slip through as "visible." Rather than continue enumerating categories one finding at a time,
 * this uses Unicode's own `Default_Ignorable_Code_Point` property, defined for exactly this
 * purpose (a code point with no visible glyph by default) and confirmed directly to already cover
 * every case above, ZWJ and the emoji-sequence exception included.
 */
export function hasVisibleContent(text: string): boolean {
  return /[^\p{Default_Ignorable_Code_Point}\s]/u.test(text);
}

/**
 * As {@link stripUnsafeCharacters}, and also replaces a literal `"` with `'`.
 *
 * Use this only where the caller interpolates the result directly inside a double-quoted phrase in
 * the message template itself (`` `Use "${...}" instead of…` ``) — an embedded `"` would otherwise
 * let fabricated pack text visually escape that quoting. Free-standing text that the template does
 * not wrap in its own quotes (a `note` appended after the quoted phrase) should use
 * {@link stripUnsafeCharacters} instead: that text's own internal quoting (`Ambiguous: "it is" or
 * "it has".`) is legitimate authored prose, not an escape attempt, and rewriting it changes
 * correct, trusted message text for no safety benefit.
 */
export function sanitizeQuotedValue(text: string): string {
  return stripUnsafeCharacters(text).replace(/"/g, "'");
}

/**
 * Code-point count of a term, treating each internal whitespace run as a single unit, matching
 * how {@link escapeForMatching}/{@link sameTermSpan} actually treat whitespace.
 *
 * Used only as a *necessary* pre-filter for {@link findCaseConflicts}, never as a verdict on its
 * own: JS's `/iu` regex canonicalisation is confirmed directly to be one-code-point-to-one
 * (`new RegExp('^ß$', 'iu').test('ss')` is `false` — unlike full Unicode case folding, which
 * would expand `ß` to `ss`), so two strings `termPattern` actually treats as the same span always
 * have equal code-point length — *once whitespace is normalised the same way the matcher itself
 * normalises it*. `escapeForMatching` turns every whitespace run into a flexible `\s+` (matching
 * one or more characters, of any length, on either side), so `"foo bar"` and `"foo  bar"` are
 * `sameTermSpan`-equivalent despite differing raw code-point counts — confirmed directly, and a
 * real miss in an earlier version of this pre-filter, which bucketed by raw length and so never
 * even tested that pair against each other. Collapsing every whitespace run to one code point
 * before counting restores the invariant.
 *
 * A length match is still only ever a candidate to confirm with {@link sameTermSpan}, never a
 * substitute for it — equal length does not imply equivalence (ASCII `A` and fullwidth `Ａ` are
 * both length 1, and are visually/case-fold-similar enough that an NFKC-based canonicalisation
 * this function used to rely on falsely merged them, confirmed directly: `'Ａ'.normalize('NFKC')
 * .toLowerCase() === 'a'` while `/^A$/iu.test('Ａ')` is `false`).
 *
 * `Array.from` over a string iterates *code points*, not user-perceived grapheme clusters (an
 * `Intl.Segmenter` count), which is exactly what this needs: the invariant above is about
 * code-point count, not grapheme count.
 */
function codePointLength(term: string): number {
  return Array.from(term.trim().replace(/\s+/g, ' ')).length;
}

/**
 * Above this many entries sharing the same {@link codePointLength}, {@link findCaseConflicts}
 * reports that whole bucket as {@link CaseConflictScan.unchecked} instead of exhaustively
 * confirming it.
 *
 * The check is quadratic per length bucket, which is the DoS-shaped cost Codex's review on this PR
 * flagged (`additional` is reachable from an untrusted pack's own `rules[].options`, per
 * {@link reportCaseConflict}'s doc comment, so this is a real cost an untrusted pack can impose,
 * not only an operator's own mistake) — reproduce the shape with a same-length benchmark of a few
 * thousand entries rather than trusting a one-off measurement committed here. Silently treating an
 * oversized bucket as conflict-free was
 * tried first and rejected on review: a bucket this large could still contain a genuine conflict
 * (`Foo`/`foo` among 500 unrelated same-length keys, say), and reporting "no conflict" without
 * having checked is a false all-clear. Failing the rule instead, honestly naming the bucket as
 * unverified, is the safer default — {@link reportUncheckedGroup} is the caller-side half of this.
 */
const EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH = 500;

/**
 * Total pairwise `sameTermSpan` comparisons {@link findCaseConflicts} will attempt across every
 * length bucket combined, not just within any one bucket.
 *
 * {@link EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH} alone bounds cost per bucket, but not in total: an
 * untrusted pack can keep every bucket at exactly that limit and supply arbitrarily many buckets
 * — Codex's review on this PR flagged exactly this shape (many buckets, each individually within
 * the per-bucket limit). `test/unit/rules.test.ts`'s "bounds total cost across many buckets" test
 * reproduces the adversarial shape and asserts a wall-clock ceiling directly, rather than this
 * comment committing a one-off measurement that would drift from the real cost as the
 * implementation or runtime changes. Once processing a bucket would push the running total over
 * this budget, that bucket (and every one after it) is reported as
 * {@link CaseConflictScan.unchecked} instead of partially or fully processed — the same
 * fail-closed behaviour as one bucket over the per-length limit, just budgeted globally instead of
 * per length. The chosen value leaves room for several buckets at the per-length cap, or many more
 * smaller ones, before the budget is spent.
 *
 * This counts comparisons, not the work each one costs — see {@link MAX_TOTAL_COMPARISON_WORK} for
 * the budget that closes that gap.
 */
const MAX_TOTAL_COMPARISONS = 500_000;

/**
 * Total `pairs × key-length` work {@link findCaseConflicts} will attempt across every length
 * bucket combined, alongside (not instead of) {@link MAX_TOTAL_COMPARISONS}.
 *
 * {@link MAX_TOTAL_COMPARISONS} treats every `sameTermSpan` comparison as equal-cost, but a regex
 * match's cost scales with the length of the strings it matches — Codex's review on this PR found
 * that a bucket comfortably within the pair-count budget can still be expensive if its keys are
 * individually very long, so the whole bucket's cost scales with `pairs × length`, not `pairs`
 * alone.
 *
 * The length used is each bucket's *raw, untrimmed* code-point count (tracked alongside the bucket
 * during grouping), not {@link codePointLength} — two follow-up rounds of the same review each
 * found a different way the collapsed/trimmed length under-charges the real cost:
 *
 * - `codePointLength` collapses a long *internal* whitespace run to one unit, but
 *   `escapeForMatching`/{@link sameTermSpan} still scan every one of those whitespace characters
 *   on every comparison, so a key built almost entirely of internal whitespace bucketed (and
 *   costed) as short.
 * - Trimming *leading/trailing* whitespace before measuring hid the same problem in the other
 *   direction: `escapeForMatching`'s own `.trim()` call, and `sameTermSpan`'s `b.trim()`, each cost
 *   time proportional to the *untrimmed* length regardless of how much they strip, so a key with a
 *   long leading or trailing run was still expensive to re-trim on every comparison even though the
 *   trimmed result was short.
 *
 * Charging the collapsed or trimmed length would have let either shape bypass this budget.
 * `test/unit/rules.test.ts`'s "bounds total cost by key length", "...uncollapsed whitespace", and
 * "...untrimmed length" tests reproduce all three shapes directly, rather than this comment
 * committing a one-off measurement. Once a bucket's own or the running weighted total would exceed
 * this budget, it is reported as {@link CaseConflictScan.unchecked} the same way as the other two
 * limits.
 *
 * A later round of the same review found this budget itself had a gap: it only weighed the
 * pairwise scan's cost, not the fixed per-key self-test cost `findCaseConflicts` runs before that
 * scan (see its own comment on `selfTestWork`) — a bucket too small to cost anything pairwise
 * (a singleton, say) still paid that self-test cost with nothing here to bound it across many such
 * buckets. `selfTestWork` is now included in what this budget tracks.
 */
const MAX_TOTAL_COMPARISON_WORK = 25_000_000;

/**
 * One {@link CaseConflictScan.unchecked} group, naming both its keys and *why* they went
 * unconfirmed — a bucket that individually exceeds {@link EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH}
 * is a different situation for a caller (and a reader of the resulting notice) than a
 * comfortably-sized bucket that only lost out to the total {@link MAX_TOTAL_COMPARISONS} or
 * {@link MAX_TOTAL_COMPARISON_WORK} budget because earlier buckets already spent most of it, or a
 * bucket whose keys were too long for the underlying regex engine to compare at all (`'comparison-
 * failed'`; see the `try`/`catch` in {@link findCaseConflicts}) — collapsing all three into one
 * shape would report the wrong constraint as the reason a rule got skipped.
 */
export interface UncheckedGroup {
  /** The keys in this bucket, unconfirmed either way. */
  readonly keys: string[];
  /** Which limit stopped this bucket from being checked. */
  readonly reason: 'bucket-too-large' | 'total-budget-exceeded' | 'comparison-failed';
}

/** {@link findCaseConflicts}'s result: confirmed conflicts, and buckets too large to confirm. */
export interface CaseConflictScan {
  /** Groups confirmed, via the real matcher, to map to different values. */
  readonly conflicts: string[][];
  /** Groups whose case-conflict status was never determined; see {@link UncheckedGroup.reason}. */
  readonly unchecked: UncheckedGroup[];
}

/**
 * Group the keys of a term map by case-fold equivalence and report every group whose members do
 * not all resolve to the same value.
 *
 * `termPattern()` matches case-insensitively, so `Use` and `use` claim the same source span; the
 * first one in object key order silently wins and the other's mapping never applies. That is only
 * a real conflict when the two keys disagree about the replacement — `{ Use: ['employ'], use:
 * ['employ'] }` is redundant but not contradictory.
 *
 * Every reported conflict is confirmed with {@link sameTermSpan} — the actual matcher — rather
 * than a cheaper canonicalisation, because a canonicalisation broad enough to catch every case
 * `sameTermSpan` recognises (Greek final sigma, the Latin long s) is also broad enough to falsely
 * merge keys the matcher treats as distinct (ASCII/fullwidth Latin letters); see
 * {@link codePointLength}'s doc comment for both confirmed examples. {@link codePointLength}
 * narrows the candidates checked, as a size (not a correctness) optimisation.
 */
export function findCaseConflicts<T>(
  entries: Readonly<Record<string, T>>,
  valuesEqual: (a: T, b: T) => boolean,
): CaseConflictScan {
  const items = Object.entries(entries);

  const byLength = new Map<number, { bucket: [key: string, value: T][]; maxRawLength: number }>();
  for (const item of items) {
    const length = codePointLength(item[0]);
    const rawLength = Array.from(item[0]).length;
    const entry = byLength.get(length);
    if (entry === undefined) byLength.set(length, { bucket: [item], maxRawLength: rawLength });
    else {
      entry.bucket.push(item);
      if (rawLength > entry.maxRawLength) entry.maxRawLength = rawLength;
    }
  }

  const groups: [key: string, value: T][][] = [];
  const unchecked: UncheckedGroup[] = [];
  let comparisonsSpent = 0;
  let workSpent = 0;
  for (const { bucket, maxRawLength } of byLength.values()) {
    if (bucket.length > EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH) {
      unchecked.push({ keys: bucket.map(([key]) => key), reason: 'bucket-too-large' });
      continue;
    }
    const bucketCost = (bucket.length * (bucket.length - 1)) / 2;
    // Two self-tests per key (`sameTermSpan` and `termPattern`, below), each proportional to the
    // bucket's raw length — this is the per-key work the pairwise `bucketWork` term does not
    // cover. Without it, a bucket costs nothing by this budget's own accounting whenever
    // `bucket.length` is small (a singleton bucket has `bucketCost === 0` regardless of its key's
    // length), so a pack supplying many singleton buckets of long keys — never colliding, so
    // never bucketed together, so never contributing pairwise cost — would still impose unbounded
    // self-test work with nothing here to stop it. Confirmed as a real gap by Codex's review on
    // this PR.
    const selfTestWork = 2 * bucket.length * maxRawLength;
    const bucketWork = bucketCost * maxRawLength + selfTestWork;
    if (
      comparisonsSpent + bucketCost > MAX_TOTAL_COMPARISONS ||
      workSpent + bucketWork > MAX_TOTAL_COMPARISON_WORK
    ) {
      unchecked.push({ keys: bucket.map(([key]) => key), reason: 'total-budget-exceeded' });
      continue;
    }
    comparisonsSpent += bucketCost;
    workSpent += bucketWork;
    // `sameTermSpan` compiles a `RegExp` from each key, and the underlying engine refuses to
    // compile one past its own internal size limit — a version-specific threshold this comment
    // does not pin a number to; `test/unit/rules.test.ts`'s "degrades to unchecked instead of
    // crashing" test reproduces the failure directly on whatever engine runs it. Neither
    // `MAX_TOTAL_COMPARISONS` nor `MAX_TOTAL_COMPARISON_WORK` catches this: a bucket of just two
    // such keys costs one comparison, comfortably under both budgets. Uncaught, that exception
    // would escape this whole function, then the `superRefine` callback calling it, then
    // `safeParse` itself, crashing the run instead of the schema-validation failure this rule is
    // supposed to degrade to. Buffer this bucket's groups locally and only merge them in on
    // success, so a bucket that fails partway through reports honestly as
    // {@link CaseConflictScan.unchecked} rather than contributing a
    // partial, silently-incomplete scan.
    try {
      // A key only has its own compile-safety exercised when it is used as `sameTermSpan`'s first
      // argument (the side actually compiled into a pattern; the second is only `.trim()`'d and
      // tested) — the pairwise loop below only calls it that way for a key still unconsumed when
      // its own turn as `current` arrives. Confirmed directly: a bucket of exactly one such key
      // never calls `sameTermSpan` at all, so `findCaseConflicts` reports it neither conflicting
      // nor unchecked, passing validation without ever attempting to compile it. The same gap
      // applies to any key a peer already claimed as its own `candidate` before its own turn as
      // `current` arrived. Self-testing every key up front, before any pairwise work, exercises
      // every key's own compile-safety exactly once regardless of the role it plays below.
      //
      // `sameTermSpan`'s anchored `^...$` pattern is not a reliable proxy for `termPattern`'s own
      // lookaround-boundary shape (the one `findTerm` actually uses to match this key against real
      // document text): confirmed directly, a `RegExp` object survives construction no matter how
      // long the pattern is — the compile step that can throw `SyntaxError` for an oversized or
      // pathologically-shaped pattern happens lazily, on first execution (`.test()`/`.exec()`/
      // `.matchAll()`), not at `new RegExp(...)` time — and the two shapes hit that lazy-compile
      // failure at different sizes for the same content. Self-testing `sameTermSpan` alone missed
      // exactly this: a key that `sameTermSpan` accepted still failed once actually exercised
      // through `termPattern`. Both shapes are self-tested here, each executed (not merely
      // constructed) so the lazy compile step is actually forced.
      for (const [key] of bucket) {
        sameTermSpan(key, key);
        termPattern(key).test(key);
      }

      const bucketGroups: [key: string, value: T][][] = [];
      const consumed = new Set<number>();
      for (let i = 0; i < bucket.length; i++) {
        if (consumed.has(i)) continue;
        const current = bucket[i];
        if (current === undefined) continue;
        const group: [string, T][] = [current];
        consumed.add(i);
        // `sameTermSpan(current[0], ...)` would recompile the same pattern from `current[0]` on
        // every `j` below; `current` is fixed for the whole inner loop, so the pattern (identical
        // to what `sameTermSpan` itself builds) is built once here and reused via `.test()`.
        const currentPattern = new RegExp(`^${escapeForMatching(current[0])}$`, 'iu');
        for (let j = i + 1; j < bucket.length; j++) {
          if (consumed.has(j)) continue;
          const candidate = bucket[j];
          if (candidate === undefined) continue;
          if (currentPattern.test(candidate[0].trim())) {
            group.push(candidate);
            consumed.add(j);
          }
        }
        bucketGroups.push(group);
      }
      groups.push(...bucketGroups);
    } catch {
      unchecked.push({ keys: bucket.map(([key]) => key), reason: 'comparison-failed' });
    }
  }

  const conflicts: string[][] = [];
  for (const group of groups) {
    if (group.length < 2) continue;
    const first = group[0];
    if (first === undefined) continue;
    const [, firstValue] = first;
    if (group.some(([, value]) => !valuesEqual(value, firstValue))) {
      conflicts.push(group.map(([key]) => key));
    }
  }
  return { conflicts, unchecked };
}

/**
 * Minimal shape `ctx.addIssue` needs, matching zod v4's `$RefinementCtx` — kept structural so this
 * helper does not depend on zod's internal types directly.
 */
export interface IssueReporter {
  addIssue(issue: { code: 'custom'; path: PropertyKey[]; message: string }): void;
}

/** One project `additional` key that collides with a pack term. */
export interface ShadowedTerm {
  readonly additionalKey: string;
  readonly packTerm: string;
}

/**
 * Split a rule's project `additional` entries into those that apply and those a pack term shadows.
 *
 * `findCaseConflicts` covers keys within `additional`. This covers the other side of #131: an
 * `additional` key and a pack entry are matched by the same `termPattern`, so a key that
 * case-folds onto a pack term claims the same span, and the pack's entry used to win silently.
 * `optionsSchema` cannot see the pack, so this runs from the rule's own `run()`.
 *
 * An entry is shadowed only when it collides with a pack term **and** disagrees with it
 * (`valuesEqual`). An agreeing entry is redundant, not contradictory, and is kept. The pack's entry
 * always wins. That includes a key that differs from the pack term only in whitespace, such as
 * `' utilize'` or `'web  site'`. Before this check, such a key was longer than the pack term, so
 * the longest-first scan let it win, and the pack's entry won only at equal length. Collision is
 * decided by
 * {@link sameTermSpan}, the real matcher, confirming only the hits of a {@link termFoldKey} index. A
 * term whose pattern the engine cannot compile counts as no collision, as in {@link findTerm}.
 *
 * Both inputs must already have the rule's `allow` filter applied: a disabled term claims no span.
 */
export function splitShadowedAdditional<T, V>(
  packEntries: readonly { readonly term: string; readonly value: V }[],
  additional: readonly (readonly [key: string, value: T])[],
  valuesEqual: (additionalValue: T, packValue: V) => boolean,
): { readonly kept: [key: string, value: T][]; readonly shadowed: ShadowedTerm[] } {
  // Nothing to check: do no work on the pack at all.
  if (additional.length === 0) return { kept: [], shadowed: [] };
  // Index pack terms by `termFoldKey`. The key is only a necessary condition, and it can merge
  // spellings `/iu` keeps apart (`ß` and `ss`), so a bucket can hold many terms that are not one
  // span. Each additional key is therefore compared with each member of its own bucket directly:
  // the cost is bounded by additional keys x bucket size, never bucket size squared.
  const buckets = new Map<string, { term: string; value: V }[]>();
  for (const entry of packEntries) {
    const fold = termFoldKey(entry.term);
    const bucket = buckets.get(fold);
    if (bucket === undefined) buckets.set(fold, [{ term: entry.term, value: entry.value }]);
    else bucket.push({ term: entry.term, value: entry.value });
  }
  // A global budget on confirmations, as in `findCaseConflicts`. An adversarial pack can make one
  // bucket large and `additional` can be large too. Past the budget a key is kept unconfirmed and
  // no warning is raised. At match time the longest-first scan then decides, as it did before this
  // check existed: the pack's entry wins at equal length, but a whitespace variant of a pack term
  // wins over it.
  let budget = MAX_SHADOW_CONFIRMATIONS;
  const kept: [key: string, value: T][] = [];
  const shadowed: ShadowedTerm[] = [];
  for (const [key, value] of additional) {
    let hit: string | undefined;
    for (const candidate of buckets.get(termFoldKey(key)) ?? []) {
      if (budget <= 0) break;
      budget -= 1;
      if (spansEqual(candidate.term, key) && !valuesEqual(value, candidate.value)) {
        hit = candidate.term;
        break;
      }
    }
    if (hit === undefined) kept.push([key, value]);
    else shadowed.push({ additionalKey: key, packTerm: hit });
  }
  return { kept, shadowed };
}

/** Most `sameTermSpan` confirmations {@link splitShadowedAdditional} will make in one call. */
const MAX_SHADOW_CONFIRMATIONS = 200_000;

/** {@link sameTermSpan}, with a term the engine cannot compile counting as no match. */
function spansEqual(a: string, b: string): boolean {
  try {
    return sameTermSpan(a, b);
  } catch {
    return false;
  }
}

/**
 * A hash key that every {@link sameTermSpan}-equal pair shares, so it can index terms. It is a
 * necessary condition only: equal keys are candidates, and {@link sameTermSpan} still decides.
 *
 * Whitespace is trimmed and collapsed as `escapeForMatching` does. Case goes
 * lower-upper-lower: `/iu` uses simple case folding, which `toLowerCase()` alone misses (`s` and
 * the long s `ſ`, `ß` and capital sharp s `ẞ`). Checked exhaustively over every code point pair
 * with a case mapping: every pair the `/iu` matcher equates shares this key.
 */
function termFoldKey(term: string): string {
  return term.trim().replace(/\s+/g, ' ').toLowerCase().toUpperCase().toLowerCase();
}

/**
 * Build the `additional-term-shadowed` notice for one rule, or `undefined` when nothing collides.
 *
 * Both names are display text from supplier-controlled sources (`options.additional` also arrives
 * through an untrusted pack's own `rules[].options`, and the pack term through its dictionary), so
 * they go through {@link sanitizeQuotedValue}, as {@link reportCaseConflict} does. A warning, not
 * `rule-options-invalid`: that code skips the whole rule, which would also discard the pack's
 * entries and the rest of `additional`.
 */
export function shadowedTermNotice(
  ruleId: string,
  shadowed: readonly ShadowedTerm[],
): RunNotice | undefined {
  if (shadowed.length === 0) return undefined;
  const pairs = shadowed
    .map(
      (s) =>
        `"${sanitizeQuotedValue(s.additionalKey)}" (the rule pack lists ` +
        `"${sanitizeQuotedValue(s.packTerm)}")`,
    )
    .join(', ');
  return {
    code: 'additional-term-shadowed',
    level: 'warning',
    message:
      `Rule "${ruleId}" skipped ${shadowed.length} "additional" ` +
      `${shadowed.length === 1 ? 'entry that disagrees' : 'entries that disagree'} with the rule pack's own ` +
      `entry for the same term, matched without regard to case or spacing: ${pairs}. The rule pack's entry ` +
      'applies. Remove the project entry, or list each spelling in "allow" to switch off both.',
    detail: { ruleId },
  };
}

/**
 * Report one `findCaseConflicts` group through a `superRefine` context, naming the conflicting
 * keys.
 *
 * The keys themselves are supplier-controlled in the same sense `preferred.to`/`unapproved
 * .alternatives` are (`options.additional` is user config, but `rule.optionsSchema.safeParse`
 * also runs against `packSpec.options` — src/core/runner.ts's `rawOptions = { ...packSpec
 * ?.options, ...stripControlKeys(userConfig) }` — and `rulePackRuleSpecSchema.options` is an
 * unconstrained `z.record(z.string(), z.unknown())`, src/rule-pack/schema.ts). This message is
 * rendered verbatim by the CLI and the textlint adapter's notice reporting, the same as
 * `Diagnostic.message`, so the keys go through {@link sanitizeQuotedValue} before interpolation.
 */
export function reportCaseConflict(
  ctx: IssueReporter,
  group: readonly string[],
  noun: 'alternatives' | 'replacements',
): void {
  ctx.addIssue({
    code: 'custom',
    path: ['additional'],
    message:
      `${group.map((key) => `"${sanitizeQuotedValue(key)}"`).join(' and ')} are case-equivalent ` +
      `keys that resolve to the same source span but map to different ${noun}.`,
  });
}

/**
 * Report one `findCaseConflicts` {@link CaseConflictScan.unchecked} group: keys that could not be
 * confirmed, one way or the other, whether any of them collide.
 *
 * The message names which limit stopped the check ({@link UncheckedGroup.reason}) rather than
 * always blaming this group's own length: a bucket well under
 * {@link EXHAUSTIVE_FOLD_SCAN_LIMIT_PER_LENGTH} can still end up unchecked if earlier buckets
 * already spent most of {@link MAX_TOTAL_COMPARISONS} or {@link MAX_TOTAL_COMPARISON_WORK}, and
 * telling that caller "too many keys share this length" would misidentify the actual constraint
 * and the actual fix (reduce keys overall, or their length, not just how many share this length).
 *
 * Names a sample rather than every key, both because the full list can be long and because each
 * key is display text (see {@link reportCaseConflict}'s doc comment on provenance) sanitized the
 * same way.
 */
export function reportUncheckedGroup(
  ctx: IssueReporter,
  group: UncheckedGroup,
  noun: 'alternatives' | 'replacements',
): void {
  const sample = group.keys
    .slice(0, 3)
    .map((key) => `"${sanitizeQuotedValue(key)}"`)
    .join(', ');
  let message: string;
  if (group.reason === 'bucket-too-large') {
    message =
      `${group.keys.length} keys (for example ${sample}) are the same length once whitespace ` +
      `runs are normalised — too many to exhaustively check for a case-insensitive collision ` +
      `over their ${noun}. Reduce how many keys share this length, or split them across more ` +
      'than one rule configuration.';
  } else if (group.reason === 'total-budget-exceeded') {
    message =
      `${group.keys.length} keys (for example ${sample}) could not be checked for a ` +
      `case-insensitive collision over their ${noun}: checking them would exceed the total ` +
      `comparison budget shared across every key length in this "additional" map, even though ` +
      'this group alone is well within the per-length limit. Reduce the total number of keys, ' +
      'their length, or split them across more than one rule configuration.';
  } else {
    message =
      `${group.keys.length} keys (for example ${sample}) could not be checked for a ` +
      `case-insensitive collision over their ${noun}: at least one of them is too long for the ` +
      'underlying matcher to compare. Shorten these keys, or split them across more than one ' +
      'rule configuration.';
  }
  ctx.addIssue({ code: 'custom', path: ['additional'], message });
}

/**
 * The canonical key of a vocabulary term. Two terms have the same key exactly when
 * {@link termPattern} matches them as one term, which is when {@link sameTermSpan} equates them.
 *
 * The regex matcher stays the definition, and this key follows it. `termPattern` trims the term and
 * matches each whitespace run with `\s+`, so the key trims the term and collapses each run to one
 * space. The `/iu` flag equates two code points when they have the same simple case folding, so the
 * key replaces each code point with one fixed member of its case-fold class (see
 * {@link caseFoldClasses}). The `/iu` flag maps one code point to one code point: `ß` does not
 * match `ss`, and the dotless `ı` does not match `i`.
 *
 * `test/unit/term-identity.test.ts` proves the equivalence. It checks every pair of code points
 * that has a case mapping, and generated terms with whitespace runs.
 */
export function termIdentity(term: string): string {
  const collapsed = term.trim().replace(/\s+/g, ' ');
  if (!/[^\p{ASCII}]/u.test(collapsed)) return collapsed.toLowerCase();
  let key = '';
  for (const char of collapsed) {
    key += char.charCodeAt(0) < 0x80 ? char.toLowerCase() : (caseFoldClasses().get(char) ?? char);
  }
  return key;
}

/** The last code point that has a case mapping. The test of {@link termIdentity} checks it. */
const LAST_CASED_CODE_POINT = 0x1_ffff;

let foldClasses: Map<string, string> | undefined;

/**
 * Each non-ASCII code point that shares its `/iu` case-fold class with a different code point,
 * mapped to the representative of that class. Built once, at the first use.
 *
 * Two code points that `/iu` equates always have the same lower-upper-lower mapping, so that
 * mapping makes the candidate groups. It can also join code points that `/iu` keeps apart (`ı` and
 * `i`). The regex itself then splits each group into its real classes. The representative is the
 * lowest code point of the class. When that code point is ASCII, it is lowercased, so that it agrees
 * with the ASCII path of {@link termIdentity}.
 */
function caseFoldClasses(): Map<string, string> {
  if (foldClasses !== undefined) return foldClasses;
  const groups = new Map<string, string[]>();
  for (let codePoint = 0; codePoint <= LAST_CASED_CODE_POINT; codePoint += 1) {
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) continue;
    const char = String.fromCodePoint(codePoint);
    if (char.toLowerCase() === char && char.toUpperCase() === char) continue;
    const candidateKey = char.toLowerCase().toUpperCase().toLowerCase();
    const group = groups.get(candidateKey);
    if (group === undefined) groups.set(candidateKey, [char]);
    else group.push(char);
  }
  const classes = new Map<string, string>();
  for (const group of groups.values()) {
    const split: { readonly pattern: RegExp; readonly members: string[] }[] = [];
    for (const char of group) {
      const home = split.find(({ pattern }) => pattern.test(char));
      if (home === undefined) {
        split.push({ pattern: new RegExp(`^${escapeForMatching(char)}$`, 'iu'), members: [char] });
      } else home.members.push(char);
    }
    for (const { members } of split) {
      // Groups fill in code point order, so the first member is the lowest.
      const lowest = members[0];
      if (lowest === undefined) continue;
      const representative = lowest.charCodeAt(0) < 0x80 ? lowest.toLowerCase() : lowest;
      for (const member of members) {
        if (member !== representative && member.charCodeAt(0) >= 0x80) {
          classes.set(member, representative);
        }
      }
    }
  }
  foldClasses = classes;
  return classes;
}

/** Escape regex metacharacters and collapse whitespace runs to a flexible `\s+`. */
function escapeForMatching(term: string): string {
  return term
    .trim()
    .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    .replace(/\s+/g, '\\s+');
}

/** Build a whole-word, case-insensitive matcher for a term or multi-word phrase. */
export function termPattern(term: string): RegExp {
  const escaped = escapeForMatching(term);
  return new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'giu');
}

/**
 * Whether `a` and `b` are the same term for `termPattern()`'s matching purposes — not merely
 * `String.prototype.toLowerCase()`-equal.
 *
 * `/iu` implements full Unicode case folding, which is not the same relation `toLowerCase()`
 * computes: `/s/iu` matches the Latin small letter long s (`ſ`, U+017F), but `'s'.toLowerCase()
 * !== 'ſ'.toLowerCase()` — confirmed directly. A case-conflict check keyed on `toLowerCase()`
 * would therefore miss a real collision between `additional` keys `s` and `ſ`, or their Greek and
 * Turkish counterparts, leaving exactly the "object key order silently decides" ambiguity #125
 * exists to reject. This asks the same regex engine `findTerm` actually uses, anchored to the
 * whole string on both sides, rather than reimplementing its notion of "the same letter".
 */
export function sameTermSpan(a: string, b: string): boolean {
  return new RegExp(`^${escapeForMatching(a)}$`, 'iu').test(b.trim());
}

export interface TermMatch {
  readonly range: SourceRange;
  readonly text: string;
}

export interface IndexedTermMatch extends TermMatch {
  readonly termIndex: number;
}

/**
 * The longest joined pattern, in characters, that `buildClaimingTermScanner` builds. A longer
 * pattern is not built, and the scanner uses the per-term scan.
 *
 * The engine compiles the joined pattern lazily, at the first match, and the stack depth of that
 * compile grows with the pattern. The limit is on length, not on the number of terms, because a
 * phrase adds more to the pattern than a word. In V8 on Node 22, the compile overflowed the stack
 * at about 55,000 characters for four-word phrases and at about 95,000 characters for words. The
 * compile also takes time: about 80 milliseconds at this limit. The limit also keeps the number
 * of named captures far below the engine's limit (32,767 in V8), so `new RegExp` cannot refuse
 * the pattern when it is built.
 */
export const MAX_JOINED_PATTERN_LENGTH = 16_384;

/** A sentence scanner from {@link buildClaimingTermScanner}. */
export interface ClaimingTermScanner {
  (sentence: Sentence): readonly IndexedTermMatch[];
  /**
   * True while the scanner uses the joined pattern. False when it uses the per-term scan: from
   * the start, or after the joined pattern failed to compile.
   */
  readonly joined: boolean;
}

/**
 * Build one sentence scanner for a priority-ordered term list.
 *
 * The result equals the former nested `for term -> findTerm` loop. For each term in priority
 * order, take its `findTerm` matches. Keep a match only when no kept match overlaps it.
 * `test/unit/rules.test.ts` runs that loop as an oracle against this scanner.
 *
 * The scanner reads the sentence once. A required lookahead finds each position where any term
 * matches. At that position, one optional lookahead for each term records every term that matches,
 * not only the first. Then, for each term, the scanner keeps its matches from left to right and
 * skips a match that overlaps the previous one, as `matchAll` does in `findTerm`.
 *
 * The scanner uses the per-term scan instead for an empty list, a blank term, or a joined pattern
 * longer than `maxPatternLength`. It also changes to the per-term scan, for this sentence and all
 * later sentences, when the joined pattern fails to compile. `maxPatternLength` is a parameter
 * only so that a test can remove the limit.
 */
export function buildClaimingTermScanner(
  terms: readonly string[],
  maxPatternLength: number = MAX_JOINED_PATTERN_LENGTH,
): ClaimingTermScanner {
  const scanTermByTerm = (sentence: Sentence): readonly IndexedTermMatch[] => {
    const claimed: SourceRange[] = [];
    const out: IndexedTermMatch[] = [];
    for (const [termIndex, term] of terms.entries()) {
      for (const match of findTerm(sentence, term)) {
        if (claimed.some((range) => match.range.start < range.end && range.start < match.range.end))
          continue;
        claimed.push(match.range);
        out.push({ ...match, termIndex });
      }
    }
    return out;
  };

  let source: string | undefined;
  if (terms.length > 0 && terms.every((term) => term.trim().length > 0)) {
    const bodies = terms.map((term) => `${escapeForMatching(term)}(?![\\p{L}\\p{N}_])`);
    // `(?:(?=(?<tN>...))|)` is an optional lookahead. The `u` flag refuses a quantified lookahead.
    const captures = bodies.map((body, index) => `(?:(?=(?<t${index}>${body}))|)`).join('');
    source = `(?<![\\p{L}\\p{N}_])(?=(?:${bodies.join('|')}))${captures}`;
  }
  const pattern =
    source !== undefined && source.length <= maxPatternLength
      ? new RegExp(source, 'giu')
      : undefined;

  const scanJoined = (sentence: Sentence, joined: RegExp): readonly IndexedTermMatch[] => {
    const byTerm: TermMatch[][] = terms.map(() => []);
    try {
      for (const match of sentence.masked.matchAll(joined)) {
        const groups = match.groups ?? {};
        const start = sentence.range.start + match.index;
        for (let termIndex = 0; termIndex < terms.length; termIndex += 1) {
          const text = groups[`t${termIndex}`];
          if (text === undefined) continue;
          byTerm[termIndex]?.push({ range: { start, end: start + text.length }, text });
        }
      }
    } catch {
      // The joined pattern compiles lazily, inside `matchAll`, like `termPattern`'s. A
      // pathological term can make that compile fail (see `findTerm`). Do not compile it again for
      // each sentence. Use the per-term scan, so `findTerm`'s own guard drops only the failing term.
      scanner.joined = false;
      return scanTermByTerm(sentence);
    }
    const claimed: SourceRange[] = [];
    const out: IndexedTermMatch[] = [];
    for (const [termIndex, matches] of byTerm.entries()) {
      // `matchAll` in `findTerm` resumes after each match, so it never returns overlapping
      // repeats of one term. Matches arrive here in start order.
      let previousEnd = -1;
      for (const match of matches) {
        if (match.range.start < previousEnd) continue;
        previousEnd = match.range.end;
        if (claimed.some((range) => match.range.start < range.end && range.start < match.range.end))
          continue;
        claimed.push(match.range);
        out.push({ ...match, termIndex });
      }
    }
    return out;
  };

  const scanner = Object.assign(
    (sentence: Sentence): readonly IndexedTermMatch[] =>
      scanner.joined && pattern !== undefined
        ? scanJoined(sentence, pattern)
        : scanTermByTerm(sentence),
    { joined: pattern !== undefined },
  );
  return scanner;
}

/**
 * Find every occurrence of `term` in a sentence.
 *
 * Matching runs against `sentence.masked`, so a term can never match inside protected content.
 * Returned ranges are absolute offsets into the source document.
 *
 * `termPattern(term)`'s compiled `RegExp` only fully compiles on first execution (confirmed
 * directly: construction alone never throws, no matter how long or pathologically-shaped `term`
 * is — the failure surfaces lazily, inside `matchAll` here), and the size at which that lazy
 * compile fails is sensitive to how much call stack is already in use at the point of execution —
 * confirmed directly, the same term and the same pattern shape can succeed at a shallow stack
 * depth and fail deeper in a real call chain. `findCaseConflicts`'s own self-test of this same
 * shape, at schema-validation time, cannot rule this out for every later call from a different
 * point in the call stack at document-analysis time — this is `findTerm`'s own, independent
 * guard, not a duplicate of that one. A term this pathological is never going to usefully match
 * real prose anyway, so treating the failure as "no match in this sentence" costs nothing a
 * legitimate rule pack or config would ever need.
 */
export function findTerm(sentence: Sentence, term: string): TermMatch[] {
  const out: TermMatch[] = [];
  try {
    for (const m of sentence.masked.matchAll(termPattern(term))) {
      const start = sentence.range.start + m.index;
      out.push({ range: { start, end: start + m[0].length }, text: m[0] });
    }
  } catch {
    return [];
  }
  return out;
}

/**
 * Apply the source's capitalisation to a replacement.
 *
 * `Utilise` → `Use`, `UTILISE` → `USE`, `utilise` → `use`.
 */
export function matchCapitalisation(source: string, replacement: string): string {
  if (source.length === 0) return replacement;
  const isUpper = source === source.toUpperCase() && /[A-Z]/.test(source);
  if (isUpper) return replacement.toUpperCase();
  const first = source[0];
  if (first !== undefined && first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement.charAt(0).toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

/** Prose words of a sentence: protected tokens removed. */
export function sentenceProseWords(sentence: Sentence): Word[] {
  return proseWords(sentence.words);
}

/** A short excerpt for the `evidence` field, collapsed to one line. */
export function excerpt(text: string, max = 120): string {
  const single = text.replace(/\s+/g, ' ').trim();
  return single.length <= max ? single : `${single.slice(0, max - 1)}…`;
}

/** Sibling list items: same depth, contiguous in document order, all `list-item`. */
export function groupSiblingListItems(blocks: readonly TextBlock[]): TextBlock[][] {
  const groups: TextBlock[][] = [];
  let current: TextBlock[] = [];
  let currentDepth = -1;
  for (const block of blocks) {
    if (block.kind !== 'list-item') {
      if (current.length > 0) groups.push(current);
      current = [];
      currentDepth = -1;
      continue;
    }
    if (current.length === 0 || block.depth === currentDepth) {
      current.push(block);
      currentDepth = block.depth;
    } else {
      groups.push(current);
      current = [block];
      currentDepth = block.depth;
    }
  }
  if (current.length > 0) groups.push(current);
  return groups.filter((g) => g.length >= 2);
}
