/**
 * Rules that the textlint preset turns off unless a configuration names them.
 *
 * These candidate generators are noisy, dominate output volume, and never assert a deterministic
 * violation. The edit-time hook runs the preset after every write, so they start off there.
 *
 * The preset still declares every rule `true` in its `rulesConfig`, so textlint always runs the rule
 * module. The "off" is the lowest layer of the shared configuration merge in `getAnalysis`
 * (`src/textlint/adapter.ts`): it applies only when no layer has an entry for the rule. Any entry
 * for the rule turns it on, unless that entry sets `enabled: false`. An entry can come from the
 * `.ste-ai.json` `rules`, from a `shared.rules` textlint option, or from the rule's own non-empty
 * textlint options. `ste-ai lint` does not use this layer.
 */
export const FAST_DEFAULT_OFF: ReadonlySet<string> = new Set([
  'passive-voice-candidate',
  'noun-cluster-candidate',
  'ambiguous-pronoun-candidate',
]);
