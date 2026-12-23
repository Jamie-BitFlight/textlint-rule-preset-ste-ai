# Provisional rules

Every rule in this package is **provisional**. Each rule is an ordinary controlled-language editing heuristic. It was authored for this project. It is not a reproduction of any standard. See [`DISCLAIMER.md`](./DISCLAIMER.md) for why no normative material is present.

Each entry below is the target of the `meta.sourceRef` of the corresponding rule. Each entry states what the rule triggers on. It also states why the heuristic is defensible. Most important, it states how the rule is known to be wrong. The failure modes are not hypothetical. Most were observed while running the rule set over the fixture corpus.

Rules are grouped by whether they can decide on their own.

---

## Deciding rules

These have an exact, reproducible trigger and emit `deterministic-violation`.

### sentence-length-procedural

**Triggers** when a sentence classified as an instruction meets two conditions. It is at least `limits.sentenceReadabilityFloorWords` words long (bundled default 20). **And** its Flesch-Kincaid grade level exceeds `limits.proceduralMaxGradeLevel` (bundled default 7).

**History.** This rule used to trigger on raw word count alone (bundled default 20 words). The maintainer explicitly instructed that it be replaced with the mechanism below. The replacement was made on the understanding that it trades one documented failure mode for a different one. See "Known failure modes" below for both directions of that trade. The `maxGradeLevel` and `floorWords` per-rule options replace the old `maxWords` option. A pack or config that still sets `maxWords` is silently ignored, not rejected. Per-rule options are the one part of the configuration that is not strict. The option schema of the rule drops what it does not recognise. So a stale `maxWords` produces no error. Everywhere else, an unrecognised key now fails the load. See `docs/configuration.md`.

**Why a readability formula, and why Flesch-Kincaid.** A word limit is objective and reproducible. But it cannot tell a genuinely hard-to-parse sentence from a long but simple one. Nested clauses and low-frequency vocabulary make a sentence hard to parse. A word limit also cannot catch a short sentence that is hard to read for reasons that word count does not see. The package [`text-readability`](https://www.npmjs.com/package/text-readability) exposes several formulas. These include Flesch-Kincaid grade and Gunning Fog. They also include Simple Measure of Gobbledygook (SMOG), Dale-Chall and others. Flesch-Kincaid grade level was chosen over Gunning Fog for a specific reason. Gunning Fog counts any word of 3 or more syllables as fully "difficult". The word must not be on a fixed 3000-word "easy" list. That is a binary per-word threshold. Flesch-Kincaid only averages syllables per word. That is a smoother, less binary penalty. A hand comparison was run before committing to it. It showed the smoother penalty was measurably gentler on the identifier-heavy sentences. The `hard-negative` fixtures of this project are built around those sentences.

**Why the sentences are scored on masked text, not raw text.** The rule feeds `sentence.masked` to `fleschKincaidGrade()`. It does not feed `sentence.raw`. Protected identifiers, part numbers and other opaque protected regions are already replaced there. Each is replaced with an equal-length run of `U+FFFD` characters. This happens before the sentence reaches the formula. This matters a great deal in practice. Consider the _literal spelling_ of a snake_case or CamelCase identifier. Examples are `wal_autocheckpoint` and `legacy_alter_table`. A syllable-counting formula treats such an identifier as a very long, high-syllable English word. That inflates the grade sharply. A hand comparison used a sentence of 21 words that enumerates identifiers. It measured a masked-text grade of 2.0 against a raw-text grade of 17 on the same sentence. Masking removes that effect. It leaves ordinary prose untouched, because ordinary prose contains no protected regions. Protected tokens still count towards the word-count floor. They counted towards the old word limit in the same way. A reader still has to read them. This holds even though their internal spelling should not be scored as if it were English prose.

**Why there is a word-count floor at all.** This is the granularity problem. Readability formulas are normed on passages of a paragraph or longer. They are not normed on single sentences. The `sentenceCount()` function of `text-readability` always treats a lone sentence as exactly one sentence. There is no division-by-near-zero crash. But the score is still frequently meaningless on short input. This was measured directly against every non-heading, non-table sentence in the fixture corpus of this project. Sentences of one word or a few words produced Flesch-Kincaid grades as high as 79. Examples are markdown link-text fragments, section anchors and terse labels like `Application.`. A grade of 79 is nonsense for a "sentence" of two or three words. The instability is concentrated below roughly a dozen words. The reason is that the `11.8 × syllablesPerWord` term of the formula dominates whenever `sentenceLength` (word count) is small. Below the floor, the grade is never computed. The sentence is presumed simple regardless of vocabulary. The bundled floor (20) was chosen to equal the old bundled `proceduralSentenceMaxWords` word limit. That keeps the floor comfortably clear of the observed instability region. It also keeps a recognisable anchor to the value that this replaced.

**Why the bundled threshold is lower than the starting hypothesis.** The bundled threshold is grade 7. The starting hypothesis was grade 8 to 10. A Flesch-Kincaid target of grade 8 to 10 is a reasonable starting point for technical writing in general. It does not hold up once the formula is run against real technical prose in this corpus. At grade 8 to 10 on raw text, the rule flagged several multiples of what the old word-count rule flagged. Ordinary jargon drove this overwhelmingly. Examples are `configuration`, `installation` and `PostgreSQL`. Genuine syntactic complexity did not drive it. This is the exact syllable-weighting risk that this rule was warned about before implementation. Masking protected regions removes part of that effect but not all of it. Ordinary prose words that merely happen to be long and technical still count fully. They are not protected identifiers. The bundled thresholds (7 procedural and 8 descriptive) were set empirically. They are the tightest values that still reproduce every sentence-length finding in the fixture-corpus ground truth of this project. That ground truth has 18 reviewer-confirmed findings across 14 real documents. The thresholds are lower than the hypothesis of grade 8 to 10 for two reasons. They are calibrated against masked text, not raw text. Masking already lowers the scores of most genuine sentences relative to a raw-text baseline.

**Known failure modes**

- Depends on the procedural or descriptive classifier. That classifier has no part-of-speech model (below).
- **Ordinary long technical vocabulary still inflates the score.** Masking removes the syllable inflation of _protected_ tokens. Examples are identifiers, part numbers and quantities. But an everyday technical word is not auto-detected as a protected region. Examples are `configuration`, `authentication`, `installation` and `synchronization`. Such a word is still scored as prose. It still adds syllables that the reader does not find difficult. They are common, well-known terms in their domain. This was measured across every non-heading, non-table-cell sentence in the 18 original fixture documents of this project. There are 215 sentences in total. This rule fires on 39 sentences. The old word-count rule fired on 18. The 18 old findings are a strict subset of the 39. So nothing the old rule caught was lost. But 21 sentences are newly flagged. Those 21 were read by hand. Most read as ordinary, well-edited technical prose. Examples are curl option reference text, Kubernetes audit-log description and SQLite command-line documentation. The grade of these sentences is inflated mainly by domain-standard vocabulary length. Genuinely tangled sentence structure is not the cause. This is a real regression relative to the much smaller false-positive surface of the old rule. It is not hypothetical. It is the main reason this change is not an unqualified improvement.
- **Rewriting for word count does not reliably satisfy this rule.** The reverse also holds. Splitting a long sentence into two does not reliably lower the Flesch-Kincaid grade of the resulting sentences. Legalistic or jargon-dense source prose can produce split sentences. Their _individual_ grade levels can be unchanged or higher than the original. Examples are safety language from the Occupational Safety and Health Administration (OSHA) and Node.js module resolution semantics. This can happen even though the word count of each half dropped.
- A sentence that lists many identifiers is now measurably **less** likely to be falsely flagged. Pure word count flagged it more often. The reason is the masked-text scoring above. This was the original concern of the `hard-negative` fixtures. It measurably improved. See `docs/DISCLAIMER.md` and the hard-negative fixtures themselves for what "measurably" means here. Spot checks used constructed long sentences of 21 to 26 words that enumerate identifiers. These were comfortably over the old word limit. They scored Flesch-Kincaid grades of 2 to 3 on masked text. That is well under the bundled thresholds. The old rule would have flagged them unconditionally.
- Headings and table cells are excluded by default. A genuinely over-long or complex heading is missed.
- A sentence shorter than the floor is never flagged, however hard its vocabulary is to parse. This is a deliberate trade against the granularity problem above. It is not an oversight.

### sentence-length-descriptive

As above with `limits.descriptiveMaxGradeLevel` (bundled default 8) and the same `limits.sentenceReadabilityFloorWords` floor, applied to descriptive sentences.

### unapproved-vocabulary

**Triggers** when a word or phrase appears in the active pack's `dictionary.unapproved`.

**Rationale** A closed list is exact. Longest-match wins so `prior to` is preferred over a hypothetical `prior`.

**Fix** Attached only when the pack sets `safeSubstitution: true`, and then only if the central autofix gate also passes. The bundled pack marks just six entries safe:

- `utilise`/`utilize` → `use`.
- `whilst` → `while`.
- `amongst` → `among`.
- `prior to` → `before`.
- `subsequent to` → `after`.
- `in order to` → `to`.

**Known failure modes**

- Word-sense blind. In "terminate the cable", the word `terminate` is a wiring operation. It is not a synonym for "stop". Enable `adjudicateSense` to route flagged words to the `approved-word-sense` evaluator. Or add the term to `allow`.
- The bundled list is deliberately small. It is not a controlled vocabulary and does not pretend to be one.

**Configuration validation** A project's `additional` map is matched the same way as the pack's own dictionary. Case and spacing do not change a match. Two keys that differ only in case or spacing, such as `Use` and `use`, would otherwise match the same span. The rule rejects such a pair when they map to different alternatives. It reports `rule-options-invalid` and skips the rule. Every other rule still runs.

A project `additional` key can also match a term in the active rule pack. The schema cannot see the pack, so the rule checks this itself when it runs. The pack's entry always wins, even over a key that differs from the pack term only in whitespace. The rule skips the project entry and reports an `additional-term-shadowed` warning that names both terms. It does not skip the rule, because the pack's entries and the rest of `additional` still apply. An entry that agrees with the pack is redundant and gets no warning. To switch a pack term off, list it in `allow`. That also switches off each project entry for the same term. One `allow` entry covers every spelling that differs from it only in case or spacing. See the tests under `an "additional" key that collides with a pack term is reported` in `test/unit/rules.test.ts`.

These checks and the matcher use one definition of the same term. It is `termIdentity` in `src/deterministic/helpers.ts`. `buildTermTable` in the same file applies `allow`, finds the conflicts, and drops the shadowed entries. It also sets the precedence. `test/unit/term-identity.test.ts` proves that each of these steps agrees with the matcher.

### preferred-terminology

**Triggers** on the pack's `dictionary.preferred` mappings plus project `additional` entries.

**Rationale** One spelling per concept, enforced mechanically.

**Known failure modes** Project `additional` entries never carry a fix. The linter cannot know whether a project-specific swap preserves meaning.

**Configuration validation** Same case-insensitive key-conflict check as `unapproved-vocabulary` above, applied to this rule's own `additional` map. The same pack-collision warning applies too. It compares the project's replacement with the pack's replacement.

### no-contractions

**Triggers** on any entry in the pack's `contractions` list, matching both `'` and `’`.

**Rationale** Contractions are harder for non-native readers and for translation memory.

**Fix** Only for unambiguous expansions. `it's`, `there's`, `that's`, `what's` and the `'d` forms are reported without a fix because they have two expansions.

**Known failure modes** A contraction quoted from a user interface or an error message string should not be changed. Put such strings in inline code or `approvedTerms`. Then they are protected.

### punctuation-constraints

**Triggers** on semicolons, slashes between words and exclamation marks. It also triggers on ellipses and parentheses inside an instruction. It also triggers on more than `maxCommas` commas (default 3).

**Rationale** Each of these either joins two statements or hides one.

**No fix** Removing any of them requires deciding how to restructure the sentence.

**Known failure modes**

- A semicolon inside SQL or shell syntax described in prose is flagged unless it is in inline code. Observed on the SQLite fixtures. It is recorded as a disputed finding rather than "fixed".
- `and/or` is flagged. That is usually right. But `input/output` in a product name is flagged too.

### no-repeated-words

**Triggers** on the same prose word twice in a row, separated only by whitespace.

**Fix** Deletes the duplicate. But the autofix gate refuses when deletion would change a negation count. So `not not` is reported without a fix. `had` and `that` are allow-listed by default.

### abbreviation-introduction

**Off by default.** Most of its findings in short texts, such as chat replies, are noise. A reader who does not know an abbreviation can ask. Turn the rule on with `{ "enabled": true }` in the rule's options.

**Triggers** on the _first_ use of an abbreviation-shaped token (2–6 upper-case letters). It fires only when two conditions both hold. The token is not introduced as `Full Name (ABC)` or `ABC (Full Name)`. And the token is not in the well-known list.

**Known failure modes — narrowed, not eliminated**

- **Command and keyword names in ordinary prose are still misread.** They look like abbreviations. The corpus-wide false positives on `VACUUM`, `ANALYZE`, `PRAGMA`, `FIPS` and `RFC` are gone. `VACUUM`, `ANALYZE` and `PRAGMA` are now in the default well-known list. Config assignments such as `PRAGMA secure_delete=ON` are masked as protected regions. Standards citations such as `RFC 2817` and `FIPS 140-2` are masked as identifiers. A bare all-caps token is masked when another naming region in the same document corroborates it. What remains is the case that none of those mechanisms reach. It is a command or product name in running prose. Nothing nearby corroborates it. Three such findings survive on the corpus:
  - `FULL` in "Plain VACUUM (without FULL)" (`postgres-vacuum-overview`).
  - `LLVM` in "Building LLVM" (`llvm-getting-started-build`).
  - `ON` in the upper-case CMake assignment `LLVM_INSTALL_UTILS=ON` (`llvm-standalone-build-table`). Its key is upper-case. So it does not match the lower-case config-fragment pattern.

  All three are recorded as `disputed` in the fixture annotations. Add such terms to `additionalWellKnown` or to `approvedTerms`.

- The default well-known list is a judgement call, not a standard.

### number-unit-format

**Triggers** on a quantity written against its unit (`25Nm`), or on a decimal comma.

**This is the only rule that reads inside protected numeric expressions**, declared by `inspectsProtectedRegions: true`.

**Never offers a fix.** The autofix policy forbids automated edits to quantities. Inserting a space is still an edit to a quantity. A suggestion is offered for a human to apply.

### list-instruction-structure

**Triggers** on sibling list items that disagree about terminal punctuation or initial capitalisation. It also triggers on a numbered step that contains more sentences than `limits.maxSentencesPerProceduralStep` (default 1).

**Known failure modes** Sibling grouping is positional. Items are siblings when they are contiguous and at the same indent depth. Interleaved nested lists can split a group.

### one-instruction-per-sentence

**Triggers as a violation** only on the unambiguous shape. The shape is an instruction that starts with an imperative verb. It contains a coordinating conjunction (`and`, `then`, `and then`, `or`) followed by another imperative verb. The word after that verb must show that it is a verb. These words show it:

- A determiner or a quantifier, such as `the` or `several`.
- An object pronoun, such as `it`.
- A number, in digits or in words, such as `two`.
- A word with a capital letter, such as `LLVM`.
- A protected literal, such as a code span.
- A particle or a preposition, such as `off` in `turn off`.
- An adverb, such as `quickly`.

**Triggers as a candidate** on two ambiguous shapes. The first is a comma-joined clause with a second imperative verb. The second is a verb after a conjunction, with none of these words after it. Many such words are also nouns. In `Replace the gasket and seal.`, the word `seal` is a noun. Each candidate goes to the `one-instruction-per-sentence` evaluator, or is reported as `review-required` when adjudication is off.

**No fix.** Splitting a sentence is a decision about procedural order.

**Known failure modes** `Remove the cover and the filter` is one action on two objects. It is correctly ignored, but only because `the` follows the conjunction. In `Check the pump and record sheet.`, the word `record` is a noun. The rule sends this sentence to review, because no object follows `record`. A noun from the verb list that has a determiner after it is still misread as a second action.

---

## Candidate-only rules

These never assert a violation. They detect a shape that cannot be decided lexically. They hand it to a named semantic evaluator. With semantic analysis disabled, they degrade to `review-required`. The textlint preset turns off every rule in this section by default. This keeps edit-time feedback fast. A `.ste-ai.json` entry for a rule turns it on again, for a deeper, noisier review pass. See [fast and deep passes](configuration.md#fast-and-deep-passes).

### Measured precision of the candidate heuristics

Reviewers judged **every candidate passage** that the rule set emits across the fixtures. They judged each one against the rule intent below, and nothing else. The verdicts are in `fixtures/verdicts/`. They are merged into `candidateAdjudications` in each annotation record. Every record names what produced it. The page [`fixtures.md`](./fixtures.md#how-the-adjudication-was-run) explains how the adjudication was run. It also says what that method does and does not establish. Read it before treating the table below as an independent measurement. `test/architecture/corpus-figures.test.ts` derives the table from the annotations. Quote the table, not a copy of it.

| Rule                           | Candidates | Confirmed defects | Non-defects |
| ------------------------------ | ---------: | ----------------: | ----------: |
| `passive-voice-candidate`      |         50 |                 2 |          48 |
| `noun-cluster-candidate`       |         21 |                 0 |          21 |
| `ambiguous-pronoun-candidate`  |         30 |                 2 |          28 |
| `one-instruction-per-sentence` |          2 |                 1 |           1 |
| **Total**                      |    **103** |             **5** |      **98** |

**Read this before quoting any figure from the semantic evaluation.** Few flagged passages are real defects. That is the headline result of this corpus. It has three consequences:

1. **These heuristics have a very high false-positive rate on well-edited technical documentation.**

That is why they are candidate-only. It is also why they default to `info` severity. It is also why they must never be promoted to hard violations on this evidence.

2. **`noun-cluster-candidate` has no observed true positive at all.**

Every one of its verdicts was a non-defect. Reviewers reported that most of its spans are not noun runs. They straddle a finite verb, a parenthetical, a table cell or a title line. Or they name a real product, such as `SSL/TLS Protocol Engine` or `Graphical User Interface (GUI)`. This is a segmentation defect as much as a comprehension one. The rule should be treated as unvalidated.

3. **Recall is not measurable on this corpus.**

With five positives, any recall or F1 number is noise. `formatEvaluationReport` therefore withholds recall and F1 below ten gold positives. It prints the positive count instead. Precision over the negatives is informative. Recall is not.

`test/architecture/corpus-figures.test.ts` fails when the table drifts from the corpus. This command prints the raw counts:

```bash
node -e "const fs = require('fs'); \
  const a = fs.readdirSync('fixtures/annotations').flatMap(f => \
    JSON.parse(fs.readFileSync('fixtures/annotations/' + f, 'utf8')).candidateAdjudications ?? []); \
  const by = k => a.reduce((m, r) => (m[r[k]] = (m[r[k]] ?? 0) + 1, m), {}); \
  console.log('adjudications', a.length); console.log('class', by('verdict')); console.log('rule', by('ruleId'))"
```

The suite also guards the record behind each figure. `test/fixtures/corpus.test.ts` compares every committed adjudication field by field against the reviewer run in `fixtures/verdicts/` that recorded it. So a promotion cannot be balanced against a demotion to leave a total looking untouched. And `scripts/ci/check-annotation-provenance.sh` pins each annotation by digest. A change that orphans a verdict from the passage it was written about fails `scripts/ci/check-candidate-ground-truth.sh`. The same corpus test checks both directions of that binding.

Reviewers judged against the intent documented here, not against ASD-STE100. No authorised copy was available. They were instructed to mark a passage `undecidable` rather than reason from recalled standard text. None did. **These figures are agreement with reviewers on provisional criteria. They are not a conformance measurement.**

### passive-voice-candidate

**Detects** a `be`/`get` form (`is|are|was|were|be|been|being|gets|get|got` — unchanged) followed by a past participle, optionally with a `by` agent.

**Why candidate-only.** The same string is a passive verb in "the filter must be replaced". It is an adjectival state in "the drain valve is closed". Only the first is a defect, and only in an instruction. Deciding needs meaning, so `passive-voice-adjudication` decides.

**Mechanism — a `wink-nlp` prototype (issue #35).** The `compromise` library has no passive-voice feature at all. This was confirmed directly. It is not an oversight. This codebase uses `compromise` elsewhere for imperative and function-word detection. See the section on the procedural or descriptive classifier below. This rule instead adds [`wink-nlp`](https://www.npmjs.com/package/wink-nlp) plus the `wink-eng-lite-web-model` pretrained model. They act as a filter conditioned on part-of-speech (POS) tags. The filter sits **on top of** the original regex. The regex is otherwise kept unchanged. A match still requires the same auxiliary set and the same word shape. The word shape is a regular `-ed` participle of at least 5 letters. Or it is a member of the same 70-entry irregular `PARTICIPLES` list as before. The new step is that the matched word must also be tagged `VERB` by `wink-nlp`, not `ADJ`. The old list-membership check could never draw this distinction. A participle can be adjectival in one sentence and verbal in another regardless of its spelling.

**Why the match shape was not loosened.** The `wink-nlp` model could support a looser shape. It correctly tags genuinely novel irregular participles that the old list never enumerated. Examples are `hewn` in "the gasket was hewn" and `forsaken` in "the report has been forsaken". Both tag `VERB`. Neither is in `PARTICIPLES`. The model also correctly tags an ordinary 4-letter regular participle. The old regex shape `[a-z]{3,}ed` has always been too strict to match such a word at all. Two examples are "that protocol **is used**" (`curl-url-option-reference.md`) and "**be used** inside a `VirtualHost`" (`httpd-mod-ssl-directive-config.md`). Both are genuine passives. Both were missed by the pre-existing regex. Neither improvement is exercised by this rule. Doing so would emit candidate spans that no reviewer has ever adjudicated. The candidate and ground-truth invariant of this project (`test/fixtures/corpus.test.ts`) exists specifically to catch that. These findings are reported here rather than silently worked around. They are real and verified. They need a human review pass before they can be admitted.

**Measured effect on `fixtures/original/*.md`.** This covers all 18 documents. It compares the state before and after. Both runs use the same fixed `fixtures/annotations/*.json` ground truth.

|  | Old regex (list-membership) | New (`wink-nlp` tag-conditioned) |
| --- | --: | --: |
| Total candidates | 53 | 50 |
| Matched to a `violation` verdict | 2 | 2 |
| Matched to a `non-violation` verdict | 51 | 48 |
| Candidate with no matching verdict | 0 | 0 |

Both of the 2 confirmed real defects of the corpus are still caught. This was checked directly. It was not inferred from the count. All 3 removed candidates are documented `non-violation` in the ground truth. For 2 of the 3, the reasoning of the reviewer is an adjectival or state characterization. The distinction between the `VERB` and `ADJ` tags reproduces it directly:

- `httpd-mod-ssl-directive-config.json`, `"is\ndisabled"` (span 633 to 644). The reviewer wrote that it "states a configuration state, adjectival rather than a passive action". The reviewer also wrote that it "describes the shipped default". `wink-nlp` tags `disabled` as `ADJ` here.
- `httpd-mod-ssl-directive-config.json`, `"be configured"` (span 997 to 1010). The reviewer wrote "a stated property/limitation of the directive". The reviewer also wrote "not an instruction whose actor matters". `wink-nlp` tags `configured` as `ADJ` here.
- `httpd-mod-ssl-overview.json`, `"be configured"` (span 474 to 487). The reviewer wrote that it is "a capability statement about the module in descriptive overview prose, not an instruction". `wink-nlp` tags `configured` as `ADJ` here too.

**Known false positive introduced by the substrate.** A small override mitigates it. The model tags `code` as `VERB` immediately after a `be` auxiliary with no article. An example is "The SQLite library **is code** that implements…" (`sqlite-cli-description.md`). It does this regardless of surrounding context. This was confirmed directly. It is reproducible across several rewordings. The word `code` is ambiguous between verb and noun. So are `record`, `file` and `access` (see `imperative-verbs.ts`). The coarser universal tagset of `wink-nlp` resolves the ambiguity the wrong way here. `compromise` resolves the equivalent case correctly elsewhere in this codebase. A single-word override (`WINK_FALSE_VERB_TAGS` in `candidate-rules.ts`) excludes the word. It was found empirically. It was not enumerated in advance. It is not exhaustive. A corpus this small cannot prove there are no others.

**Known limitation the tag-conditioning does not fix.** The universal POS tagset of `wink-nlp` is too coarse. It does not distinguish tense and aspect finely enough. So it cannot separate a genuine passive from an active progressive. Examples are "is running" and "is installing". Both tag `VERB`. The shape gate of the regex already excludes `-ing` words entirely. It checks for the `-ed` suffix or membership in `PARTICIPLES`. So this never surfaces in practice. But it means the `VERB` versus `ADJ` distinction does less grammatical work than it might appear to. The model also still gets a real passive wrong in at least one case found during exploration. In "The device **gets configured** automatically", it tags `configured` as `ADJ`. This parallels the `ADJ` tagging of "gets configured" seen with `is` and `be`. Yet this is a genuine passive, not a stative description. The substrate cannot always tell "was configured [in the past]" from "is [currently] configured [state]" from tag alone.

**Verdict.** This is a real, measured but modest precision improvement. Candidates fell from 53 to 50 (−5.7% on this corpus), with 0 recall loss on the 2 known defects. There is one false positive introduced by the substrate, found and mitigated. There is one known miscall, unfixed. There is one deliberately unexercised recall opportunity, the `used`, `hewn` and `forsaken` cases. It would need a human review pass before landing. This is not "delete the list, `wink-nlp` is better". It is a plausible, defensible layer added on top of the list. It is worth a second opinion from the maintainer. That should come before it is treated as the production mechanism rather than a prototype.

### noun-cluster-candidate

**Detects** a run of consecutive content words. The run must be longer than `limits.maxNounClusterLength` (default 3). It has no function word, no imperative verb and no protected token between the words.

**Why candidate-only.** `Transport Layer Security certificate chain` is a standard name followed by a conventional pair. `engine oil pressure warning lamp test procedure` is genuinely opaque. The shapes are identical. `noun-cluster-comprehension` decides. It is instructed that component identity outranks simplification.

**Known failure modes — this rule is unvalidated.** Measured: **no confirmed defects** (see the precision table above). Reviewers found that most spans are not noun runs at all. A span can cross a finite verb such as `allows`, `include` or `named`. Or it crosses a parenthetical, a table cell or a `See [` link. Some spans run into the title line under a directive. The remaining spans name real components. Treat any finding from this rule as unsubstantiated until the span detection is corrected and the corpus re-reviewed. The architectural cause is hand-written regex scanning rather than a real parser. That cause and the proposed fix are tracked in [issue #25](https://github.com/Jamie-BitFlight/textlint-ASD-ai/issues/25).

### ambiguous-pronoun-candidate

**Detects** two shapes. The first is a bare demonstrative used as a subject (`This prevents…`). The second is `it`, `they` or `them` in a sentence whose local context offers at least `minAntecedents` (default 2) candidate antecedents.

**Why candidate-only.** Which antecedent a reader will choose is not a lexical fact. `pronoun-antecedent-ambiguity` decides. It is forbidden from guessing an antecedent.

**Known failure modes.** The antecedent count is a crude content-word count over the current and previous sentence. It over-triggers in dense technical prose. The default threshold of 2 is a compromise. The `info` severity reflects the uncertainty. The measured-precision table above gives its confirmed defects and candidates. Reviewers noted a specific failure. A list whose every item begins with `it` shares one implied referent. Such a list produces one candidate per item. And "no explicit antecedent" is not the same defect as "more than one plausible antecedent". The proposed antecedents were also sometimes past participles rather than selectable nouns.

---

## False positives observed on the corpus

These were found by running the rule set over `fixtures/original/`. They are recorded as `disputed` findings in the adjudication records. They are the honest known limits of the current rule set.

| What fires | On what | Why it is wrong | Mitigation |
| --- | --- | --- | --- |
| `abbreviation-introduction` | `FULL`, `LLVM`, `ON` | Command names, product names and CMake literals are not abbreviations of a longer phrase | `additionalWellKnown`, or `approvedTerms` |
| `punctuation-constraints` | `SSL/TLS` | A fixed compound protocol name, not an ambiguous `and/or` | `approvedTerms` |
| `punctuation-constraints` | semicolons in an `(i)/(ii)/(iii)` legal list | List separators in a regulatory enumeration, not run-on joins | `forbidSemicolon: false` for such documents |
| `punctuation-constraints`, `no-contractions` | `'hello!'` inside an **unfenced** terminal transcript | If the source does not mark a transcript as code, the linter has no way to know it is not prose | a fenced transcript, or `extraProtectedPatterns` |
| `sentence-length-descriptive` | a flat HTML index of `PRAGMA` names rendered as text | Not a sentence at all. There is no punctuation for the segmenter to use | none — inherent to unstructured input |

The first two rows share one shape. **A token looks like prose, but it is an identifier.** The rule pack's `approvedTechnicalTerms` and the config's `approvedTerms` exist for this. Reach for them first on a real corpus.

One corpus finding was a defect in the analyser, not a rule limit. It is fixed. The mask covered a markdown link destination and its closing `]`. That left the opening `[` unpaired. `sentence-splitter` then read the rest of the block as bracketed. It merged every following sentence into one. That inflated sentence-length findings on any paragraph with a link. See the regression test in `test/unit/protected-regions.test.ts`.

A second defect was found the same way. `number-unit-format` read the fractional part of a bare number as its unit. A version string such as `3.20.5` produced a finding. Its suggested repair was not a number. The unit now may not start with a decimal separator. See the regression tests in `test/unit/rules.test.ts`.

A third defect was the hyphen. `number-unit-format` read `2021-06` as `2021` plus the unit `-06`, and `5-10` as `5` plus the unit `-10`. A hyphen between digits is a date, a version segment or a range. It is never a unit. The unit now may not start with a hyphen, an en dash or an em dash. The unit that follows a range stays checked. In `5-10mm`, the quantity is `-10`, so the rule still suggests `-10 mm`. With a decimal end, as in `5-10.5mm`, the range and the quantity form one region, and the rule checks the unit against `10.5`. The range `5-10 mm` has correct spacing and gets no finding. See issue #148. Ranges written with `to` also check the unit against the second number.

## The procedural or descriptive classifier

Several rules depend on `detectMode()`. It decides whether a passage is an instruction. As of the [`compromise`](https://www.npmjs.com/package/compromise) integration (issue #35), it asks a grammatical question. Does the passage open with an imperative-mood verb? It asks this via `sentenceOpensImperative()` in `src/core/pos-tags.ts`. It no longer tests set membership against a closed word list. It still only looks at the sentence opener. So the oldest known limit of the classifier is unchanged:

- `Record the value.` → procedural (correct).
- `Record the value is stored in flash.` → procedural (wrong, because it is descriptive).

`src/core/imperative-verbs.ts` (`IMPERATIVE_VERBS`) survives, but its role changed. It is no longer consulted as `Set.has()` membership anywhere outside `pos-tags.ts`. It is now:

- A **domain lexicon** taught to `compromise` via `addWords`. The context-sensitive tagger of `compromise` can then recognise technical verbs that it does not know out of the box. This was confirmed directly. The words `torque`, `flash`, `mark` (as a verb) and `source` all default to a non-verb reading until taught this way. So do `sync`, `query`, `rebase`, `unset` and `serialise` or `serialize`. Only words that `compromise` does not already tag as a verb are taught. Direct testing found that `addWords` _replaces_ the richer, conjugation-aware tag of `compromise` for a word it already knows. It does not add to that tag. For example, `addWords({build: 'Verb'})` turns `Build` from `Verb·PresentTense·Infinitive` into `Verb·PastTense`. The test sentence is "Build, flash, and run a sample application". So every word is checked against a pristine tag lookup before it is taught.
- A **fallback** for words that `compromise` tags wrongly. This holds even with full sentence context (below). It also covers a rare case. There the `compromise` tokenisation of a sentence does not align with the word tokeniser of this project.

The old `FUNCTION_WORDS` and `isFunctionWord` of `src/deterministic/helpers.ts` moved into `pos-tags.ts` for the same reason. They back `noun-cluster-candidate` and `ambiguous-pronoun-candidate`. There, the tag of `compromise` and list membership are a **union**. They are not tag-first with the list as fallback. Corpus validation found that `compromise` mistags unambiguous closed-class words even with full sentence context. The words `no` and `so` tag as `Expression`. The word `under` tags as `Adjective` in "is under the exclusive control of". These cases were confirmed directly. They are not alignment misses. This is also a known limitation of this design. A closed list can wrongly treat a word as _always_ a function word. The motivating examples of this issue are `per` as a unit marker and `further` as a comparative adjective. Adding `compromise` does not fix this. The list still fires unconditionally. And the tag of `compromise` is exactly the thing just shown to be unreliable here.

**More known failure modes.** Corpus validation found all of them. Each was fixed with a small, documented override rather than silently accepted:

- `compromise` tags a capitalised sentence-initial word as an imperative verb when it collides with a common English verb. It does so regardless of what the word names. In `VACUUM reclaims storage occupied by dead tuples.`, the PostgreSQL command `VACUUM` gets `Verb·Imperative`. That error cascades. The real verb `reclaims` then gets a noun tag. The line `List Of PRAGMAs …` has the same failure with `List`. It is a heading rendered as a run-on Title Case line in `fixtures/original/sqlite-pragma-hard-negative.md`. That fixture is named for exactly this kind of trap. A two-word override list in `pos-tags.ts` excludes both words. It was found empirically against this corpus. It was not enumerated in advance.
- `compromise` does not tag `#Imperative` on any verb in a coordinated imperative list. The example is "Build, flash, and run a sample application." This was confirmed directly. None of the three verbs gets the tag. `sentenceOpensImperative` recovers this. It also accepts a bare tag on the very first word of a sentence. The tag must be infinitive, non-passive and non-gerund. That is otherwise a vanishingly rare shape outside imperative mood. A guard rejects a word that a colon immediately follows, such as `Note:` or `Exception:`. Such a word is a label. It is not a verb taking an object.
- `pos-tags.ts` has two checks for "is this a bare verb". They answer different questions. `isBareVerbTagSet` accepts `Infinitive` **or** `PresentTense`. It asks "is this word functioning as a verb at all right now?". That is the broad signal that `noun-cluster-candidate` and `ambiguous-pronoun-candidate` need. `isImperativeOpenerTagSet` requires `Infinitive`. It asks "does this word open or continue an imperative _clause_?". `sentenceOpensImperative` uses it in the coordinated-list fallback above. `one-instruction-per-sentence` uses it in its conjunction and comma detection. `compromise` tags an inflected third-person finite verb as `Verb·PresentTense` with no `Infinitive`. Examples are "removes", "sends" and "logs". A genuine bare command verb has the same tag shape plus `Infinitive`. So the broad check alone previously misread the second verb as a second instruction. The sentence was "Install the agent, which logs events and sends reports." It is a single instruction followed by a descriptive relative clause. It was reported as containing two instructions. The word "sends" sits right after the conjunction "and". So it satisfied the broad check that accepts `PresentTense` only. `chatgpt-codex-connector` found this (P1) against the single-predicate version.
- `have`, `has` and `had` are excluded from the tag-based signal "is this a bare action verb". The conjunction and comma detection of `one-instruction-per-sentence` uses that signal. These verbs are also excluded: `do`, `does` and `did`. And `be`, `being` and `been`. And `get`, `gets` and `got`. And `go` and `goes`. The exclusion applies even though `compromise` correctly tags them as bare verbs. It was the one regression that corpus validation found against the annotated ground truth. The sentence is "Select, and have each affected employee use, the types of PPE…". Without the exclusion, it went from a `one-instruction-per-sentence` **candidate** to an immediate `deterministic-violation`. It is in `fixtures/annotations/osha-ppe-requirements.json` and is a confirmed real defect. The candidate path is the candidate and adjudication architecture of this project working as intended. The immediate violation skipped semantic adjudication. The verdict was right. The architecture was bypassed for the wrong reason. The same tag would misfire on ordinary descriptive prose that uses "have" as an auxiliary near an unrelated "and".
- `sentenceOpensImperative` does not strip a leading run of the placeholder character. A repeated placeholder character masks protected content before grammatical classification runs. Examples of protected content are an inline-code identifier, a URL and a quantity. The function does strip leading whitespace or markup (`>`, `*`, `_`, `-`). A masked run in subject position is a real, unknown token. It occupies the subject of the sentence. It is not decoration to skip over. An example is "`workers` run the service and emit metrics". The masked text is a placeholder run standing for "workers", then " run the service and emit metrics". Skipping the run unconditionally previously let "run" read as a bare sentence-opening imperative. This happened on the direct `analyseDocument` or `scanBlocks` path. The masked identifier is the actual subject. A masked _structural_ marker is unaffected. Examples are a blockquote arrow and an emphasis marker. The marker must sit immediately and contiguously next to the verb it introduces, with no separating space. The tokeniser of `compromise` folds that run into the token of the following word regardless. `chatgpt-codex-connector` found this (P2).

Add project verbs with `extraImperativeVerbs`. They are taught to `compromise` the same way as the built-in domain lexicon. The same already-known-as-verb guard applies. So a configured verb genuinely participates in mood detection. An entry may be a multi-word phrase such as `"power cycle"`. It is taught and matched as that whole phrase, not as its individual words. `["power cycle"]` and `["power", "cycle"]` are different configurations with different effects. The former teaches only the two-word command "power cycle the device". The latter teaches "power" and "cycle" as independent one-word verbs.

**Measured corpus effect.** This covers `fixtures/original/*.md`, all 18 documents. It compares the state before and after this change.

| Rule | Before | After | Note |
| --- | --: | --: | --- |
| `list-instruction-structure` | 3 | 3 | Unaffected — does not depend on imperative or function-word detection. |
| `one-instruction-per-sentence` | 6 | 6 | Same count. The composition is unchanged after the auxiliary-verb fix above. |
| `noun-cluster-candidate` | 35 | 24 | −11. This rule has **zero** confirmed true positives among its reviewed candidates (below). Every removed candidate is a reduction of an already-100%-false-positive heuristic, not a recall loss. |
| `ambiguous-pronoun-candidate` | 34 | 30 | −4. Both of the rule's 2 confirmed true positives (`httpd-mod-ssl-directive-config`, `postgres-vacuum-overview`) were checked directly and are still generated as candidates. |

The one confirmed `one-instruction-per-sentence` true positive (`osha-ppe-requirements`) was also checked directly. It is still generated as a candidate, not a hard violation.
