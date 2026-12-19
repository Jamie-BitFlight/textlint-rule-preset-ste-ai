# Configuration

## textlint

`.textlintrc.json` — enable the whole preset:

```json
{
  "plugins": {
    "@textlint/markdown": true,
    "@textlint/text": true
  },
  "rules": {
    "preset-ste-ai": true
  }
}
```

Or select and tune individual rules. Per-rule options are **nested under the preset key**, not written as `"preset-ste-ai/<rule-id>"`. textlint resolves anything beginning with `preset-` as a package name. A slashed key is therefore looked up as a package called `preset-ste-ai/<rule-id>`. That package is not found, and the whole configuration silently loads no rules at all.

```json
{
  "rules": {
    "preset-ste-ai": {
      "sentence-length-procedural": { "maxGradeLevel": 6 },
      "sentence-length-descriptive": { "maxGradeLevel": 7 },
      "no-contractions": true,
      "abbreviation-introduction": {
        "enabled": true,
        "additionalWellKnown": ["WAL"]
      },
      "punctuation-constraints": { "maxCommas": 2 },
      "passive-voice-candidate": false
    }
  }
}
```

[`examples/`](../examples/) has a complete working file in this shape, plus a sample document to run it against — see [`examples/README.md`](../examples/README.md) to try it. Two separate checks keep it honest. `test/e2e/example-config.test.ts` validates its JSON shape: only known rule ids, and plugins declared as real dependencies. `scripts/ci/check-textlint-configs-resolve.sh` runs the example through the real `textlint` CLI's own module resolution. It asserts the CLI reports real findings. Shape-valid is not the same as resolvable. A gap between the two is what broke in pull request (PR) [#86](https://github.com/Jamie-BitFlight/textlint-rule-preset-ste-ai/pull/86).

### Fast and deep passes

The preset turns off these candidate generators: `passive-voice-candidate`, `noun-cluster-candidate` and `ambiguous-pronoun-candidate`. With no configuration for them, they stay off, so an agent can run the fast pass after every write. Any `rules` entry for one of them turns it on, unless the entry sets `"enabled": false`. The entry can be in `.ste-ai.json`, or in the rule's own options in the textlint configuration. The plain value `true` in the textlint configuration does not turn one on. `ste-ai lint` runs them by default. The rule pack decides every other rule through its `enabled` flags. The provisional pack turns off these rules: `abbreviation-introduction`. `test/architecture/preset-defaults-doc.test.ts` derives both lists from the code and compares them with this paragraph. `test/e2e/fast-default-candidates.test.ts` runs the preset with and without a `.ste-ai.json` entry. Run `npx ste-ai rules --json` to list every rule. For a broader human or semantic review, turn on the candidate generators in a separate textlint configuration:

```json
{
  "rules": {
    "preset-ste-ai": {
      "passive-voice-candidate": { "adjudicate": true },
      "noun-cluster-candidate": { "adjudicate": true },
      "ambiguous-pronoun-candidate": { "adjudicate": true }
    }
  }
}
```

With semantic analysis off, this pass reports candidates as `review-required`. To ask the optional local model to decide them, also set `semantic.enabled` in the shared configuration below. The candidate options can narrow the pass: `requireByAgent` for passive voice, `maxClusterLength` for noun clusters, and `minAntecedents` for pronouns. The fast pass calls the semantic service only when `semantic.enabled` is true. It then sends `one-instruction-per-sentence` candidates, and `unapproved-vocabulary` sense checks when `adjudicateSense` is on. `test/integration/fast-pass-semantic.test.ts` pins this.

### Severity

Each diagnostic carries one severity. The adapter maps it onto textlint's own severity levels. As a result, `error`, `warning`, and `info` findings are distinguishable in textlint output and to `--max-warnings`.

A diagnostic that a rule emits directly takes its severity from the first source below that has a value. The list runs from highest to lowest precedence.

1. The per-rule `severity` in the user's own configuration.
2. The per-rule `severity` in a [rule pack](rule-pack-import.md).
3. The user's `diagnostics.severity` entry for the diagnostic's category, when the user set one.
4. The rule's `defaultSeverity`, for a `deterministic-violation` finding only.
5. The built-in default of the category, listed in [diagnostic-policy.md](diagnostic-policy.md).

The `defaultSeverity` that `ste-ai rules --json` lists for a rule is therefore its runtime severity. That holds when nothing above it is set. A `review-required` finding never takes it. That finding records a case the tool could not decide, so it takes the category severity.

A per-rule `severity` overrides every other source for that rule:

```json
{ "rules": { "preset-ste-ai": { "preferred-terminology": { "severity": "warning" } } } }
```

To move a whole category, set it in the shared configuration file instead. A value set there outranks each rule's own `defaultSeverity`. This includes a value that repeats the built-in default:

```json
{ "diagnostics": { "severity": { "review-required": "warning" } } }
```

Two kinds of finding do not follow this order. They read the category severity only, so neither a per-rule `severity` nor a rule pack's `severity` changes them:

- A `review-required` finding for a candidate that no semantic evaluator decided. This is what a candidate rule such as `passive-voice-candidate` reports when semantic analysis is off.
- A finding that semantic analysis produces. This covers `probable-semantic-violation`, `suppressed-low-confidence`, and the `review-required` findings for passages the evaluator could not decide.

To move one of these, set the category in `diagnostics.severity`, as in the example above.

`test/integration/severity-precedence.test.ts` pins this order, and it compares the `ste-ai rules --json` catalog with real diagnostics.

## Shared configuration file

Several settings apply to the whole document and would otherwise have to be repeated on every rule. They are read once from a shared file, resolved in this order (first hit wins):

1. `$STE_AI_CONFIG` — an explicit path.
2. `.ste-ai.json`, `.ste-ai.jsonc`, or `ste-ai.config.json` in the textlint config base directory.
3. The same names in `process.cwd()`.
4. Built-in defaults: bundled provisional pack, semantic analysis **off**.

The CLI (`ste-ai lint`, with no `--config` flag) has no "textlint config base directory" of its own. It follows this same order starting from step 1, using `process.cwd()` for step 3. So a bare `ste-ai lint` applies the same `.ste-ai.json` as `textlint --config .textlintrc.json` does. This holds for a `pre-commit` or `prek` hook too. `ste-ai lint --staged`, the Husky recipe in [`docs/pre-commit-hooks.md`](pre-commit-hooks.md#husky), finds the configuration the same way. It reads only the staged prose from the index. The CLI's own `--config <path>` flag is a separate override. It takes precedence over all four steps above when given.

`.ste-ai.json`:

```jsonc
{
  // Path to an authorised rule pack, or an inline pack object.
  // Omit to use the bundled provisional pack. See docs/rule-pack-import.md.
  "rulePack": "./ste-rule-pack.json",

  // Terminology protected as literal names: never matched against a vocabulary list,
  // never rewritten, and excluded from noun-cluster and abbreviation heuristics.
  "approvedTerms": ["Acme WidgetPro", "Node.js", "PostgreSQL", "VACUUM", "PRAGMA"],

  // Extra regular expressions protected as identifiers. Screened before use; see
  // "Protected patterns are screened before they run" below.
  "extraProtectedPatterns": ["PN\\d{4,}", "DOC-[A-Z]{2}-\\d+"],

  // Verbs that mark a passage as an instruction, added to the built-in list.
  "extraImperativeVerbs": ["torque", "safety-wire", "swage"],

  // Fenced code block languages whose body is linted as prose. Empty by default.
  // "*" matches every fence. The fence lines themselves stay protected.
  // Only a top-level fence with no indentation is read. A fence inside a
  // blockquote or a list item stays protected.
  "codeBlocks": { "scanLanguages": [] },

  "autofix": {
    "enabled": true,
    // Accept model-proposed rewrites that passed an independent equivalence gate.
    // Off by default: enabling it trusts a model verdict to authorise a source edit.
    "allowSemanticFixes": false,
    // Apply fixes inside note, caution, warning and danger admonitions.
    // Off by default. Findings and suggestions are reported either way.
    "allowInAdmonitions": false,
  },

  // Inline `ste-ai-ignore-*` directives. See docs/suppression.md.
  "suppressions": {
    // Honour inline directives. Set false to make every directive inert: nothing is
    // scanned, nothing is withheld, and the file is reported as if it carried no directives.
    "enabled": true,
    // Permit a directive to withhold a finding inside a danger, warning or caution
    // admonition. Off by default; every suppression is recorded either way.
    "allowInAdmonitions": false,
  },

  "diagnostics": {
    "reportReviewRequired": true,
    "reportSuppressed": false,
    "onSemanticServiceFailure": "notice",
    "severity": {
      "deterministic-violation": "error",
      "probable-semantic-violation": "warning",
      "review-required": "info",
      "suppressed-low-confidence": "info",
      "infrastructure-failure": "warning",
    },
  },

  "semantic": {
    "enabled": false,
    "endpoint": "http://127.0.0.1:8080",
    "model": "local-ste-adjudicator",
    "promptVersion": "v1",
    "maxConcurrency": 2,
    "requestTimeoutMs": 20000,
    "maxTransportRetries": 2,
    "maxRepairAttempts": 1,
    "cache": true,
    "temperature": 0,
    "maxOutputTokens": 512,
    "trace": false,
    "defaultConfidenceThreshold": 0.7,
    "confidenceThresholds": {
      "passive-voice-adjudication": 0.8,
      "pronoun-antecedent-ambiguity": 0.75,
      "noun-cluster-comprehension": 0.85,
    },
    "evaluators": [],
  },

  "rules": {
    "unapproved-vocabulary": { "allow": ["terminate"], "adjudicateSense": true },
    "noun-cluster-candidate": { "maxClusterLength": 4 },
  },

  // Settings for some files only. See "Per-file overrides" below.
  "overrides": [
    {
      "files": ["docs/**/*.md"],
      "ignores": ["docs/vendor/**"],
      "codeBlocks": { "scanLanguages": ["markdown"] },
    },
  ],
}
```

### Per-file overrides

An `overrides` entry applies its settings only to the files that it matches. Each entry has these keys:

- The `files` key: one or more glob patterns. This key is necessary.
- The `ignores` key: glob patterns for files that the entry does not apply to, even when `files` matches them.
- The other keys: any setting from the shared file, with the same syntax as at the top level.

The patterns match the file path relative to the textlint configuration base directory. The `ste-ai` CLI uses the working directory. The matcher is `path.matchesGlob` from Node.js, so this feature needs Node.js 22.5 or later.

The linter applies the entries in their order, on top of the top-level settings. If two entries set the same key, the later entry wins. A rule's own textlint options and the `ste-ai` CLI flags have priority over all entries. An object setting, for example `autofix`, merges key by key. An array setting, for example `approvedTerms`, replaces the array from the top level.

You cannot set `rulePack`, `trustedRulePackIds` or `overrides` in an entry. The linter validates each entry when it loads the file, also when the entry matches no file. An incorrect key in an entry is an error, the same as at the top level.

### An unrecognised key is an error

Every object in the shared configuration is strict. A key the schema does not recognise fails the load and is named in the message, with its path:

```
Invalid ste-ai configuration:
  diagnostics.severity: Unrecognized key: "style-preference"
```

Unknown keys used to be dropped instead. That is the worst available outcome for a policy file. The config parsed, and the setting was discarded. The operator's own file then read as evidence of a policy the linter had never applied. A misspelt diagnostic category applied no severity. A mistyped `semantic` key left the timeout or threshold at its default. Nothing said so.

The one deliberate exception is `rules.<id>`, which accepts arbitrary keys. Each rule declares its own option schema. Only the rule itself, not this file, can judge whether its own options are valid. Options that no rule recognises are therefore still dropped quietly. If a rule recognises an option but rejects it, the run gets a `rule-options-invalid` notice, and that rule is skipped.

Rule _ids_ are checked even though their options are not. A `rules` key naming no rule the preset exports produces a `warning`-level `unknown-rule-id` run notice (`detail: { ruleId }`). The run continues. A configuration written for a newer version of this package therefore degrades instead of failing:

```
Configuration names rule "sentance-length-procedural", which is not a known rule,
so those options were not applied
```

A project `additional` entry can match a rule pack term without regard to case or spacing. If its value disagrees with the pack's entry, the run gets a `warning`-level `additional-term-shadowed` notice (`detail: { ruleId }`). This applies to `unapproved-vocabulary` and `preferred-terminology`. The rule keeps running. The pack's entry applies, and the project entry is skipped. This holds even for a key that differs from the pack term only in whitespace, such as `web  site` for `web site`. An entry that agrees with the pack raises no notice. Remove the project entry to clear the notice. Listing the term in the rule's `allow` option also clears it, because `allow` then switches off both entries. `allow` matches a term the same way as the rule, without regard to case or spacing. So the entry `web site` in `allow` also switches off a key such as `web  site`.

### Protected patterns are screened before they run

Every `extraProtectedPatterns` entry is checked once per run, before any of them is matched against a document. An entry that fails the check does not run. Each failure produces an `invalid-protected-pattern` run notice at `error` level. That notice is reported in `--json`, in the CLI's text output, and in `AnalysisResult.notices`. It is also reported by the textlint adapter, anchored at the document start. `detail.reason` names the specific ground:

| `detail.reason` | Refused because | Example |
| --- | --- | --- |
| `invalid-syntax` | `new RegExp(source, 'gu')` throws | `([unclosed` |
| `source-too-long` | the source exceeds `MAX_PROTECTED_PATTERN_LENGTH` (exported from `src/core/protected-regions.ts`) | — |
| `unsafe-complexity` | ReDoS analysis found polynomial or exponential backtracking | `(\d+)+` |
| `analysis-inconclusive` | ReDoS analysis could not determine whether the expression is safe | — |
| `matches-only-empty` | every possible match is zero-length, so nothing is ever protected | `^` |

A refused entry is never silently ignored, because the consequence is not local. The literals it named are matched as ordinary words by every vocabulary rule. They are also no longer masked out of the passages sent to the semantic service. Silence there would look exactly like a clean run.

`invalid-syntax` and `source-too-long` are gates checked before analysis. Valid sources are parsed by `@eslint-community/regexpp`. `recheck` classifies their ReDoS complexity. `regexp-ast-analysis` determines whether every possible match is empty. An inconclusive ReDoS result is refused rather than run. This package does not maintain a second regular-expression parser or a fallback set of hand-written complexity rules.

### Option precedence

For a rule's options, lowest first:

1. `rules.<id>` in the shared file.
2. `rules.<id>` inside a `shared` object in the rule's textlint options.
3. `rules.<id>` in each `overrides` entry that matches the file.
4. the rule's own textlint options.

Layers are merged key by key. A lower layer's `enabled: false` is therefore not lost when a higher layer sets an unrelated key.

### Inline suppression is not one of these layers

`suppressions` is read only from the shared file. There is no per-rule or per-textlint-options form of it. Inline `ste-ai-ignore-*` directives are applied after every rule has run, to the diagnostics the run produced. They cannot change a rule's options, and a rule cannot see them.

A suppressed finding is withheld from `diagnostics` but recorded in `AnalysisResult.suppressions`, in `--json`, and in a `suppressions-applied` notice. See [suppression.md](suppression.md).

## Offline, deterministic-only mode

This is the default. With `semantic.enabled` false, no network call is made at all — proven by `test/integration/semantic-service.test.ts`, which asserts the fake server received zero requests.

Passages that would have needed adjudication are reported as `review-required`. A `semantic-disabled` run notice records how many there were. Nothing is silently treated as compliant.

In this mode, `analyseText` does not create the semantic broker. So its result has this shape:

- Each `review-required` diagnostic has `producedBy: 'deterministic'`.
- The `traces` array is empty.
- A `brokerDeps.trace` observer gets no call.

The `review-required` diagnostics are the same as the ones from `analyseTextDeterministic`. `test/integration/semantic-service.test.ts` pins this shape.

To be explicit in continuous integration (CI):

```bash
npx ste-ai lint docs/**/*.md --deterministic-only
```

## Per-rule options

Each rule validates its options against its own Zod schema before it runs. The schema is the source of truth for option names, types, and defaults — not this file. Find every rule's schema with:

```bash
grep -rn '[Oo]ptionsSchema = z.object' src/deterministic/rules/*.ts
```

Each schema's own name matches its rule id (`abbreviationOptionsSchema` for `abbreviation-introduction`, `passiveOptionsSchema` for `passive-voice-candidate`, and so on). The one exception: `sentence-length.ts` exports a single `optionsSchema`, shared by both `sentence-length-procedural` and `sentence-length-descriptive`.

Every candidate rule's schema (`passive-voice-candidate`, `noun-cluster-candidate`, `ambiguous-pronoun-candidate`, and `one-instruction-per-sentence`) includes an `adjudicate` field. Setting `adjudicate: false` makes the rule report `review-required` locally instead of producing a semantic candidate.

`abbreviation-introduction` requires `minLength` to be less than or equal to `maxLength`. The two bounds become the length range of the abbreviation-shaped token it looks for. An inverted pair describes no token at all. An inverted pair is rejected when the options are validated. The rule is then skipped with a `rule-options-invalid` notice naming it, and the rest of the run still reports. Options that fail validation never abort a run. Every rule's options are validated before it runs, and a rule whose options are invalid is skipped this way.

## CLI

The CLI runs semantic analysis for a file when `semantic.enabled` is true for that file. An `overrides` entry can set it. `--semantic` turns it on for every file. `--deterministic-only` turns it off for every file, and it has priority over `--semantic`.

```bash
# machine-readable; semantic analysis follows the config
npx ste-ai lint docs/install.md --json

# with a local model, tracing each request to stderr
npx ste-ai lint docs/install.md --semantic --endpoint http://127.0.0.1:8080 --trace

# fail CI on anything needing review
npx ste-ai lint docs/**/*.md --fail-on-review

# lint the staged *.md and *.txt files from the git index, as a commit hook does
npx ste-ai lint --staged --fail-on-review

# inspect the rule set and the evaluators
npx ste-ai rules --json
npx ste-ai evaluators
```

Exit codes:

- `0` — clean.
- `1` — errors present. This also includes review-required findings when `--fail-on-review` is set.
- `2` — usage error.
- `3` — any `error`-level run notice. This means one of two things. The run had less protection than the operator's configuration asked for. Alternatively, fewer of its configured rules ran than the operator asked for. It does not mean the document itself has a finding.

Current examples of an `error`-level run notice:

- A semantic-service failure under the `error` policy.
- A refused `extraProtectedPatterns` entry. See the "Protected patterns are screened before they run" section above.
- A rule skipped over invalid options (`rule-options-invalid`, described above).

## Programmatic API

```ts
import { analyseText, analyseTextDeterministic } from 'textlint-rule-preset-ste-ai/analysis';

// Offline, synchronous, no I/O beyond reading the rule pack.
const offline = analyseTextDeterministic(source, { path: 'docs/install.md', format: 'markdown' });
for (const d of offline.diagnostics) {
  console.log(d.category, d.ruleId, d.ruleStatus, d.range, d.message);
}

// With semantic adjudication, and an injected transport for tests.
const full = await analyseText(source, {
  path: 'docs/install.md',
  config: { semantic: { enabled: true, endpoint: 'http://127.0.0.1:8080' } },
  transport: myFakeTransport, // optional dependency injection
  brokerDeps: { trace: (t) => log(t) },
  signal: abortController.signal,
});

console.log(full.notices); // run-level events: outages, disabled candidates, refused fixes
console.log(full.traces); // per-request prompt version, model id, content hash, latency
console.log(full.pack.metadata.conformanceClaim); // 'none' for the bundled pack
```

`AnalysisResult.document` is the `AnalysedDocument`. It exposes protected regions, blocks, sentences, words and `positionAt()` for converting an offset to a line and column position.
