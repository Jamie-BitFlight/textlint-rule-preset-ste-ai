import { z } from 'zod';
import { buildDiagnostic, type DeterministicRule, type RuleOutput } from '../../core/rule.js';
import type {
  CandidatePassage,
  Diagnostic,
  PreferredTermEntry,
  RuleMetadata,
  TextFix,
  UnapprovedTermEntry,
} from '../../core/types.js';
import {
  buildClaimingTermScanner,
  buildTermTable,
  excerpt,
  hasVisibleContent,
  matchCapitalisation,
  reportCaseConflict,
  sanitizeQuotedValue,
  stripUnsafeCharacters,
  type TermTable,
} from '../helpers.js';

// ---------------------------------------------------------------------------
// unapproved-vocabulary
// ---------------------------------------------------------------------------

/**
 * An `alternatives` array's effective value for case-conflict comparison purposes: each entry
 * sanitized, then any entry with no visible content dropped entirely. Order is preserved and still
 * distinguishes two otherwise-equal-looking arrays, matching `unapprovedVocabularyRule.run()`'s own
 * use of `alternatives[0]` as the fix candidate (below) — this is the same two-step transform, not
 * a looser one.
 */
function effectiveAlternatives(alternatives: readonly string[]): string[] {
  return alternatives.map(stripUnsafeCharacters).filter(hasVisibleContent);
}

const unapprovedOptionsSchema = z
  .object({
    /** Additional terms to treat as unapproved: `{ "leverage": ["use"] }`. */
    additional: z.record(z.string(), z.array(z.string())).default({}),
    /** Terms from the pack to ignore in this project. */
    allow: z.array(z.string()).default([]),
    /**
     * Ask the semantic subsystem whether a flagged word is used in a sense the pack permits.
     * Off by default so the rule stays purely deterministic unless the operator opts in.
     */
    adjudicateSense: z.boolean().default(false),
  })
  .superRefine((options, ctx) => {
    // Two `additional` keys for one term would claim the same span, and JSON key order would
    // decide which alternatives apply. `buildTermTable` finds them after `allow`, so naming the term
    // in `allow` removes the conflict (#125).
    for (const group of unapprovedTable(options, []).conflicts) {
      reportCaseConflict(ctx, group, 'alternatives');
    }
  });

/**
 * The term table of `unapproved-vocabulary`. Values are compared after the same two steps the
 * alternatives get before they reach a diagnostic or a fix: `stripUnsafeCharacters`, then
 * dropping an entry with no visible content. So `[ZWJ]` and `[]` are one value.
 */
function unapprovedTable(
  options: { readonly additional: Readonly<Record<string, string[]>>; readonly allow: string[] },
  pack: readonly UnapprovedTermEntry[],
): TermTable<UnapprovedTermEntry> {
  return buildTermTable({
    ruleId: 'unapproved-vocabulary',
    pack,
    additional: Object.entries(options.additional).map(([term, alternatives]) => ({
      term,
      alternatives,
      safeSubstitution: false,
      note: 'Supplied by project configuration.',
    })),
    allow: options.allow,
    termOf: (entry) => entry.term,
    sameValue: (a, b) =>
      JSON.stringify(effectiveAlternatives(a.alternatives)) ===
      JSON.stringify(effectiveAlternatives(b.alternatives)),
  });
}

const unapprovedMeta: RuleMetadata = {
  id: 'unapproved-vocabulary',
  title: 'Unapproved general vocabulary',
  status: 'provisional',
  sourceRef: 'provisional:docs/provisional-rules.md#unapproved-vocabulary',
  kind: 'deterministic',
  appliesTo: ['procedural', 'descriptive'],
  defaultSeverity: 'error',
  fixable: true,
  inspectsProtectedRegions: false,
  description:
    'Reports a word or phrase listed as unapproved by the active rule pack and offers the ' +
    "pack's approved alternatives. A fix is attached only when the pack marks the substitution " +
    'as unable to change technical meaning.',
};

export const unapprovedVocabularyRule: DeterministicRule<z.output<typeof unapprovedOptionsSchema>> =
  {
    meta: unapprovedMeta,
    optionsSchema: unapprovedOptionsSchema,
    run({ doc, options, pack, policy }): RuleOutput {
      const diagnostics: Diagnostic[] = [];
      const candidates: CandidatePassage[] = [];
      // `allow`, the pack-collision check (#131) and precedence are all decided by the table.
      const { entries, notices } = unapprovedTable(options, pack.dictionary.unapproved);
      const scan = buildClaimingTermScanner(entries.map((entry) => entry.term));

      for (const sentence of doc.sentences) {
        for (const match of scan(sentence)) {
          const entry = entries[match.termIndex];
          if (entry === undefined) continue;

          // Stripped once, here: `entry.alternatives` is supplier-controlled (the pack's
          // `unapprovedTermSchema.alternatives`, or a project's own `additional` entry) and
          // feeds every use below -- the displayed message, the fix `rationale`, the actual
          // `fix.text` a caller applies to the document, the `Diagnostic.suggestions` array
          // (`src/textlint/adapter.ts` builds its own rendered copy from this, but an editor's
          // "apply fix" path writes this array's own value straight into the file too), `meta`
          // (serialised verbatim by `steai lint --json`), and the semantic-adjudication payload
          // sent to the model. Stripping the source once, rather than at each render site, means
          // none of those sinks can be missed by a future addition to this list.
          // Filtered, not just mapped: a pack-supplied alternative made entirely of characters
          // `stripUnsafeCharacters` strips (control characters, bidi overrides), or entirely of
          // characters it intentionally leaves alone but which are invisible on their own (ZWJ,
          // ZWNJ, soft hyphen -- see `hasVisibleContent`'s doc comment), sanitizes to something
          // with no visible content. Keeping it here would offer that as a suggestion and, worse,
          // build a fix that replaces the matched term with nothing a reader can see --
          // `checkFixSafety`'s numeric/negation/modal/ordering checks do not catch this for an
          // ordinary word, so it would reach `--fix` unchallenged. Treating this the same as "no
          // alternative supplied" is the same fallback already below for an empty `alternatives`
          // array.
          const alternatives = entry.alternatives
            .map(stripUnsafeCharacters)
            .filter((alternative) => hasVisibleContent(alternative));
          const safeTerm = stripUnsafeCharacters(entry.term);
          const suggestion = alternatives[0];
          let fix: TextFix | undefined;
          if (entry.safeSubstitution && suggestion !== undefined) {
            fix = {
              range: match.range,
              text: matchCapitalisation(match.text, suggestion),
              rationale:
                `Rule pack marks "${sanitizeQuotedValue(safeTerm)}" → ` +
                `"${sanitizeQuotedValue(suggestion)}" as meaning-preserving.`,
              safety: 'deterministic-meaning-preserving',
            };
          }

          const alternativeText =
            alternatives.length > 0
              ? ` Use ${alternatives.map((a) => `"${sanitizeQuotedValue(a)}"`).join(' or ')}.`
              : ' The rule pack supplies no approved alternative; rewrite the sentence.';

          diagnostics.push(
            buildDiagnostic(unapprovedMeta, policy, {
              category: 'deterministic-violation',
              message: `"${match.text}" is not approved general vocabulary.${alternativeText}`,
              range: match.range,
              evidence: excerpt(sentence.raw),
              suggestions: alternatives,
              ...(fix === undefined ? {} : { fix }),
              meta: {
                term: safeTerm,
                safeSubstitution: entry.safeSubstitution,
                ...(entry.note === undefined ? {} : { note: stripUnsafeCharacters(entry.note) }),
              },
            }),
          );

          if (options.adjudicateSense) {
            candidates.push({
              id: `${unapprovedMeta.id}:${sentence.id}:${match.range.start}`,
              ruleId: unapprovedMeta.id,
              evaluatorId: 'approved-word-sense',
              range: match.range,
              passage: sentence.masked,
              passageOffset: sentence.range.start,
              payload: {
                word: match.text,
                approvedAlternatives: alternatives,
                offsetInPassage: match.range.start - sentence.range.start,
              },
              invariants: ['technical meaning', 'quantities', 'identifiers', 'negation'],
              reason: 'Word is listed as unapproved; confirm the sense used here.',
              mode: sentence.mode,
              admonition: sentence.admonition,
            });
          }
        }
      }
      return { diagnostics, candidates, ...(notices.length === 0 ? {} : { notices }) };
    },
  };

// ---------------------------------------------------------------------------
// preferred-terminology
// ---------------------------------------------------------------------------

/**
 * A `to` value's effective replacement for case-conflict comparison purposes: the sanitized value
 * itself, or a canonical empty string when that sanitized value has no visible content. Two
 * replacements that each sanitize to no visible content compare equal here even if their raw,
 * invisible-only content differs, since `preferredTerminologyRule`'s own `hasReplacement` check
 * (below) treats both identically as "no usable replacement" at runtime.
 */
function effectiveReplacement(to: string): string {
  const safe = stripUnsafeCharacters(to);
  return hasVisibleContent(safe) ? safe : '';
}

const preferredOptionsSchema = z
  .object({
    /** Extra mappings: `{ "log in": "sign in" }`. Never fixed automatically. */
    additional: z.record(z.string(), z.string()).default({}),
    allow: z.array(z.string()).default([]),
  })
  .superRefine((options, ctx) => {
    // The same check as `unapproved-vocabulary` above (#125), on the effective replacement.
    for (const group of preferredTable(options, []).conflicts) {
      reportCaseConflict(ctx, group, 'replacements');
    }
  });

/** The term table of `preferred-terminology`, compared on the effective replacement. */
function preferredTable(
  options: { readonly additional: Readonly<Record<string, string>>; readonly allow: string[] },
  pack: readonly PreferredTermEntry[],
): TermTable<PreferredTermEntry> {
  return buildTermTable({
    ruleId: 'preferred-terminology',
    pack,
    additional: Object.entries(options.additional).map(([from, to]) => ({
      from,
      to,
      safeSubstitution: false,
      note: 'Supplied by project configuration.',
    })),
    allow: options.allow,
    termOf: (entry) => entry.from,
    sameValue: (a, b) => effectiveReplacement(a.to) === effectiveReplacement(b.to),
  });
}

const preferredMeta: RuleMetadata = {
  id: 'preferred-terminology',
  title: 'Preferred terminology',
  status: 'provisional',
  sourceRef: 'provisional:docs/provisional-rules.md#preferred-terminology',
  kind: 'deterministic',
  appliesTo: ['procedural', 'descriptive'],
  defaultSeverity: 'error',
  fixable: true,
  inspectsProtectedRegions: false,
  description:
    'Enforces one spelling or wording for a concept, from the active rule pack plus project ' +
    'configuration. Fixes are attached only for pack entries flagged as meaning-preserving.',
};

export const preferredTerminologyRule: DeterministicRule<z.output<typeof preferredOptionsSchema>> =
  {
    meta: preferredMeta,
    optionsSchema: preferredOptionsSchema,
    run({ doc, options, pack, policy }): RuleOutput {
      const { entries, notices } = preferredTable(options, pack.dictionary.preferred);
      const scan = buildClaimingTermScanner(entries.map((entry) => entry.from));

      const diagnostics: Diagnostic[] = [];
      for (const sentence of doc.sentences) {
        for (const match of scan(sentence)) {
          const entry = entries[match.termIndex];
          if (entry === undefined) continue;
          // Stripped once: `entry.to`/`entry.from` are supplier-controlled and feed the fix
          // text actually written to the document, `Diagnostic.suggestions`, and `meta`
          // (serialised verbatim by `steai lint --json`), not only the rendered message and
          // rationale below.
          const safeFrom = stripUnsafeCharacters(entry.from);
          const safeTo = stripUnsafeCharacters(entry.to);
          // A pack-supplied `to` with no visible content once sanitized -- whether every
          // character was stripped outright, or what remains is only invisible format characters
          // like a lone ZWJ (see `hasVisibleContent`'s doc comment) -- would build a fix that
          // replaces the matched term with nothing a reader can see; `checkFixSafety` does not
          // catch this for an ordinary word, so an unguarded fix would reach `--fix` unchallenged.
          const hasReplacement = hasVisibleContent(safeTo);
          const replacement = hasReplacement ? matchCapitalisation(match.text, safeTo) : undefined;
          const fix: TextFix | undefined =
            entry.safeSubstitution && replacement !== undefined
              ? {
                  range: match.range,
                  text: replacement,
                  rationale:
                    `Rule pack marks "${sanitizeQuotedValue(safeFrom)}" → ` +
                    `"${sanitizeQuotedValue(safeTo)}" as a spelling choice.`,
                  safety: 'deterministic-meaning-preserving',
                }
              : undefined;
          const message = hasReplacement
            ? `Use "${sanitizeQuotedValue(safeTo)}" instead of "${match.text}".`
            : `"${match.text}" should not be used here, but the rule pack's replacement is ` +
              'blank once sanitized.';
          diagnostics.push(
            buildDiagnostic(preferredMeta, policy, {
              category: 'deterministic-violation',
              message,
              range: match.range,
              evidence: excerpt(sentence.raw),
              suggestions: replacement === undefined ? [] : [replacement],
              ...(fix === undefined ? {} : { fix }),
              meta: {
                from: safeFrom,
                to: safeTo,
                ...(entry.note === undefined ? {} : { note: stripUnsafeCharacters(entry.note) }),
              },
            }),
          );
        }
      }
      return { diagnostics, candidates: [], ...(notices.length === 0 ? {} : { notices }) };
    },
  };

// ---------------------------------------------------------------------------
// no-contractions
// ---------------------------------------------------------------------------

const contractionOptionsSchema = z.object({
  allow: z.array(z.string()).default([]),
});

const contractionMeta: RuleMetadata = {
  id: 'no-contractions',
  title: 'No contractions',
  status: 'provisional',
  sourceRef: 'provisional:docs/provisional-rules.md#no-contractions',
  kind: 'deterministic',
  appliesTo: ['procedural', 'descriptive'],
  defaultSeverity: 'error',
  fixable: true,
  inspectsProtectedRegions: false,
  description:
    'Reports contracted forms and expands them where the expansion is unambiguous. Ambiguous ' +
    'contractions such as "it\'s" (it is / it has) are reported without a fix.',
};

export const noContractionsRule: DeterministicRule<z.output<typeof contractionOptionsSchema>> = {
  meta: contractionMeta,
  optionsSchema: contractionOptionsSchema,
  run({ doc, options, pack, policy }): RuleOutput {
    // The table puts the longer term first, as in the other two vocabulary rules: the scanner
    // gives a span to the first term that matches it, so `can't` before `can't've` would claim it
    // and fix to "cannot've". The two apostrophe variants of an entry have the same length, so
    // they keep that order.
    const { entries } = buildTermTable({
      ruleId: contractionMeta.id,
      pack: pack.contractions,
      additional: [],
      allow: options.allow,
      termOf: (entry) => entry.from,
      sameValue: () => true,
    });
    const variants = entries.flatMap((entry) =>
      variantsOf(entry.from).map((term) => ({ entry, term })),
    );
    const scan = buildClaimingTermScanner(variants.map(({ term }) => term));
    const diagnostics: Diagnostic[] = [];

    for (const sentence of doc.sentences) {
      for (const match of scan(sentence)) {
        const entry = variants[match.termIndex]?.entry;
        if (entry === undefined) continue;
        // Stripped once: `entry.from`/`entry.to` are pack-supplied (`pack.contractions`) and
        // feed the fix text actually written to the document and `meta` (serialised verbatim
        // by `steai lint --json`), not only the rendered message and rationale. Matching above
        // still uses the raw `entry.from` -- stripping would not change a legitimate
        // contraction's apostrophe, but there is no reason to match against anything other
        // than what the pack actually declared.
        const safeFrom = stripUnsafeCharacters(entry.from);
        const safeTo = stripUnsafeCharacters(entry.to);
        // A pack-supplied expansion with no visible content once sanitized -- whether every
        // character was stripped outright, or what remains is only invisible format characters
        // like a lone ZWJ (see `hasVisibleContent`'s doc comment) -- would build a fix that
        // replaces the matched contraction with nothing a reader can see; `checkFixSafety` does
        // not catch this for an ordinary word, so an unguarded fix would reach `--fix`
        // unchallenged.
        const hasReplacement = hasVisibleContent(safeTo);
        const replacement = hasReplacement ? matchCapitalisation(match.text, safeTo) : undefined;
        const fix: TextFix | undefined =
          entry.safeSubstitution && replacement !== undefined
            ? {
                range: match.range,
                text: replacement,
                rationale:
                  `"${sanitizeQuotedValue(safeFrom)}" expands unambiguously to ` +
                  `"${sanitizeQuotedValue(safeTo)}".`,
                safety: 'deterministic-meaning-preserving',
              }
            : undefined;
        const expansionText =
          replacement === undefined
            ? 'the rule pack supplies no usable expansion.'
            : `Write "${sanitizeQuotedValue(replacement)}".`;
        diagnostics.push(
          buildDiagnostic(contractionMeta, policy, {
            category: 'deterministic-violation',
            message:
              `Do not use the contraction "${match.text}". ${expansionText}` +
              (entry.safeSubstitution
                ? ''
                : ` ${entry.note === undefined ? 'Confirm the intended sense.' : stripUnsafeCharacters(entry.note)}`),
            range: match.range,
            evidence: excerpt(sentence.raw),
            suggestions: replacement === undefined ? [] : [replacement],
            ...(fix === undefined ? {} : { fix }),
            meta: { contraction: safeFrom, ambiguous: !entry.safeSubstitution },
          }),
        );
      }
    }
    return { diagnostics, candidates: [] };
  },
};

function variantsOf(term: string): string[] {
  if (!term.includes("'")) return [term];
  return [term, term.replace(/'/g, '’')];
}
