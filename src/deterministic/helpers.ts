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

/** The input of {@link buildTermTable}, for one vocabulary rule. */
export interface TermTableInput<E> {
  /** The rule id, for the notices. */
  readonly ruleId: string;
  /** The active rule pack's entries, in pack order. */
  readonly pack: readonly E[];
  /** The project's `additional` entries, in key order. */
  readonly additional: readonly E[];
  /** The rule's `allow` option: terms to switch off, from either source. */
  readonly allow: readonly string[];
  /** The term that an entry matches. */
  readonly termOf: (entry: E) => string;
  /** Whether two entries for the same term have the same effect. */
  readonly sameValue: (a: E, b: E) => boolean;
}

/** The result of {@link buildTermTable}. */
export interface TermTable<E> {
  /**
   * One entry for each term identity, in scan priority order. Give their terms to
   * {@link buildClaimingTermScanner} in this order.
   */
  readonly entries: readonly E[];
  /**
   * The terms of each group of `additional` entries that share one identity but have different
   * values. The rule's option schema rejects them, through {@link reportCaseConflict}.
   */
  readonly conflicts: readonly (readonly string[])[];
  /** The `additional-term-shadowed` notice, when a project entry disagrees with the pack. */
  readonly notices: readonly RunNotice[];
}

/**
 * Decide which entries a vocabulary rule scans for. This is the only place that decides it, and
 * {@link termIdentity} is its only definition of "the same term". The steps run in this order:
 *
 * 1. `allow` switches off every entry, from the pack or the project, whose identity it lists. So
 *    one `allow` entry covers every spelling the matcher equates.
 * 2. `additional` entries that share an identity but have different values are conflicts (#125).
 *    The rule's option schema calls this function with no pack entries and rejects them.
 * 3. A project entry that shares an identity with a pack entry is dropped. When their values
 *    differ, the drop gets an `additional-term-shadowed` notice (#131). The pack's first entry for
 *    an identity is the one that applies, so the comparison is with that entry.
 * 4. Precedence comes from the source: for one identity, the pack's entry wins over the project's,
 *    and an earlier entry wins over a later one. Only one entry is kept for each identity. The
 *    length of the raw term has no effect, so whitespace around a key cannot make it win. Between
 *    different identities, the longer identity scans first, so that `prior to` claims its span
 *    before a `prior` can.
 *
 * The work is one {@link termIdentity} call for each entry and each `allow` term, plus one map
 * lookup. No step compiles a regex, so no step needs a budget.
 */
export function buildTermTable<E>(input: TermTableInput<E>): TermTable<E> {
  const { termOf, sameValue } = input;
  const allowed = new Set(input.allow.map(termIdentity));
  const rows = (entries: readonly E[], rank: number) =>
    entries
      .map((entry) => ({ entry, identity: termIdentity(termOf(entry)), rank }))
      .filter((row) => !allowed.has(row.identity));
  const packRows = rows(input.pack, 0);
  const projectRows = rows(input.additional, 1);

  const projectGroups = new Map<string, E[]>();
  for (const row of projectRows) {
    const group = projectGroups.get(row.identity);
    if (group === undefined) projectGroups.set(row.identity, [row.entry]);
    else group.push(row.entry);
  }
  const conflicts: string[][] = [];
  for (const [first, ...rest] of projectGroups.values()) {
    if (first !== undefined && rest.some((entry) => !sameValue(entry, first))) {
      conflicts.push([first, ...rest].map(termOf));
    }
  }

  const winners = new Map<string, (typeof packRows)[number]>();
  const shadowed: ShadowedTerm[] = [];
  for (const row of [...packRows, ...projectRows]) {
    const winner = winners.get(row.identity);
    if (winner === undefined) winners.set(row.identity, row);
    else if (winner.rank < row.rank && !sameValue(row.entry, winner.entry)) {
      shadowed.push({ additionalKey: termOf(row.entry), packTerm: termOf(winner.entry) });
    }
  }

  const entries = [...winners.values()]
    .toSorted((a, b) => b.identity.length - a.identity.length || a.rank - b.rank)
    .map((row) => row.entry);
  const notice = shadowedTermNotice(input.ruleId, shadowed);
  return { entries, conflicts, notices: notice === undefined ? [] : [notice] };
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
      'applies. Remove the project entry, or list the term in "allow" to switch off both.',
    detail: { ruleId },
  };
}

/**
 * Report one {@link TermTable.conflicts} group through a `superRefine` context, naming the
 * conflicting keys.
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
 * Whether `a` and `b` are the same term for {@link termPattern}: the regex matcher's own definition,
 * anchored at both ends.
 *
 * The `/iu` flag uses simple Unicode case folding, which is not the relation `toLowerCase()`
 * computes: `/s/iu` matches the long s `ſ` (U+017F), but `'s'.toLowerCase() !== 'ſ'.toLowerCase()`.
 * The rules do not call this function. They use {@link termIdentity}, a key that the tests prove
 * equal to this function, so that a lookup in a map can replace one regex for each pair.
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
 * depth and fail deeper in a real call chain. Option validation does not compile the term, so this
 * guard is the only one for a single term. A term this pathological is never going to usefully match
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
