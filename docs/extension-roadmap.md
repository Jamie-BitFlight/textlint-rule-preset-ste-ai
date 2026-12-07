# Extension roadmap

This is an assessment of where this linter can go next. It is framed against
[humanizer-stack](https://github.com/NulightJens/humanizer-stack). That project is MIT licensed,
with portions under the Creative Commons (CC) Attribution (BY) ShareAlike (SA) licence. It solves an
adjacent problem with the opposite goal.

Everything stated about humanizer-stack below was read from a clone of the repository at `main`, not
recalled. Where a claim is about behaviour, it was produced by running the code.

---

## 1. What humanizer-stack actually is

Thirteen files. Two Python scanners totalling about 400 lines, and three prompt documents packaged
as Claude Code Skills.

| Component                                                | Lines | What it is                                        |
| -------------------------------------------------------- | ----: | ------------------------------------------------- |
| `scripts/copy_scan.py`                                   |   172 | Regex scanner, 4 rule groups, surface tells       |
| `skills/structural-humanizer/scripts/structural_scan.py` |   228 | Regex scanner, 4 rule groups + 5 document metrics |
| `skills/humanizer/SKILL.md`                              |   476 | Prompt: the judgement half of the surface pass    |
| `skills/structural-humanizer/SKILL.md`                   |   152 | Prompt: six discourse audits, run one at a time   |
| `docs/PIPELINE.md`                                       |    83 | Pass ordering and layer ownership                 |

The architecture is a **two-pass pipeline**. Pass 1 fixes words and punctuation. Pass 2 fixes
discourse shape. They run in that order. An optional third "voice layer" belongs to the user. Each
pass pairs a deterministic scanner (the grep-able slice) with a prompt for a large language model
(LLM). The prompt is the judgement slice. Scanners support `--json`, `--strict` (exit 1), stdin, and
an inline `copy-ignore` suppression marker.

Its structural pass is grounded in a cited result. The StoryScope study classified 61,608 stories
using discourse features only. Every style feature was withheld. The result was 93.2% F1. A
professional span-level surface rewriter dropped detection by just 1.6 points. The argument of the
repo follows from that. Surface tells are a decaying target. Structural tells are not.

The rule groups, verbatim from the source:

- **Surface** rules:
  - `copy-em-dash`.
  - `copy-antithesis`, for the pattern "it's not just X, it's Y".
  - `hype-copy`, a list of 17 marketing-cliché patterns.
  - `copy-servile`, for the phrases "Great question" and "In conclusion".
- **Structural** rules:
  - `embodied_emotion`.
  - `stated_lesson`.
  - `tidy_closer`. It is scanned only in the final two paragraphs.
  - `vague_allusion`, for the phrases "experts say" and "studies show".
- **Metrics**:
  - `paragraph_length_cv`. A value below 0.35 is flagged as uniform.
  - `reader_address_per_100w`.
  - `numbers_per_100w`.
  - `no_concrete_numbers`.
  - `word_count`.

---

## 2. The two projects want opposite things

This matters more than any feature comparison. It decides what can be shared.

Simplified Technical English (STE) is a **convergence goal**. The point of a controlled language is
that every author writes `use`, never `utilise`. Every instruction has one action. Two writers who
describe the same procedure produce nearly the same text. Uniformity is the deliverable.

Humanizing is **convergence avoidance**. The sharpest observation of humanizer-stack is what it
calls "the trap". All five studied models occupy one tight region of structural space. Humans are
dispersed. So _rarity is the human signal_. If every piece you fix opens mid-scene and ends
unresolved, you have built a new detectable cluster.

So the same engine can serve both only if the direction of preference lives in **data, not code**.
It already does. Preferred terminology, vocabulary lists, limits and rule enablement are all
rule-pack fields. `docs/rule-pack-import.md` documents the boundary. A humanizing pack would set
`preferredTerminology` to _widen_ rather than narrow. Nothing in `src/core/` needs to know which
direction it is pushing.

One caveat is not symmetric. Our autofix gate applies the same replacement everywhere,
deterministically, by design. That is right for STE. It is exactly the trap for humanizing. A
humanizing pack must therefore ship with `autofix.enabled: false` and rely on suggestions. The
diagnostic shape already supports suggestions.

---

## 3. What transfers, and what it costs

Ranked by value over effort. The taxonomies are the cheap part. The architecture underneath them is
where the work is. Section 3.1 covers a rule pack for the tells of artificial intelligence (AI)
writing.

### 3.1 An "AI-writing tells" rule pack — small, blocked on licensing

Most of the surface taxonomy maps onto rule shapes that already exist. `hype-copy` and
`copy-servile` are lexical lists. A pack already supplies such lists to `unapproved-vocabulary` and
`preferred-terminology`. `copy-antithesis` is a phrase-pattern rule of the same shape as
`no-contractions`. `vague_allusion` is one new rule.

**This is blocked, and the blocker is real.**

Part of the surface taxonomy of humanizer-stack comes from Wikipedia's _Signs of AI writing_. That
page is CC BY-SA 4.0, a share-alike licence. This repository is MIT. `test/fixtures/corpus.test.ts`
already asserts that no fixture carries a share-alike or copyleft licence. Importing those word
lists into a bundled pack would pull share-alike obligations into MIT-licensed source. The rule-pack
import boundary is the correct place to handle this. Ship such a pack **separately, under its own
licence, loaded via `rulePack`**. Never bundle it. The same reasoning keeps ASD-STE100 content out
of this repository. Any pack derived from that material must also be authored from the licensed text
by someone who has it. It must not be reconstructed.

### 3.2 Document-scope rules — medium, and we are close

Their metrics are all computable from what `AnalysedDocument` already carries. Paragraph length
coefficient of variation needs `doc.blocks`. Reader-address and numbers-per-100-words need
`doc.sentences` and `doc.words`. Nothing new is required to compute them.

Two things are genuinely missing:

- **Position as a rule input.** `tidy_closer` only fires in the final two paragraphs. Our
  `RuleInput` has no notion of where in the document a block sits. So a rule cannot express "only
  near the end". Adding a block ordinal and a document-relative position is small. It is also useful
  beyond this one case. An STE rule that wants "the first sentence of a procedure" needs the same
  thing.
- **A category for measurements.** `paragraph_length_cv = 0.31` is not a violation. It is a number a
  human should look at. All five current diagnostic categories assert that something is wrong.
  Forcing a metric into `review-required` would overstate it. A sixth category fits the existing
  philosophy. It is named `observation` and carries a value and a reference range. We already refuse
  to let silence mean compliant. We should equally refuse to let a measurement masquerade as a
  defect.

### 3.3 Corpus-scope analysis — large, and a real architectural extension

Their sixth audit is "shape convergence". It asks whether this piece has the same skeleton as your
last three. Our architecture has no place to put that question. Every entry point analyses exactly
one document. That isolation is deliberate. It is what makes runs deterministic and cacheable.

Supporting it means a new input, something like a `CorpusProfile`. This is a set of previously
computed document-level feature vectors. The caller passes it in explicitly. The core never reads it
from disk. Determinism survives because the profile is an argument, not ambient state. This is worth
doing for STE too. Here is an example question: "this manual's sentence-length distribution has
drifted from the rest of the set". It is a genuine controlled-language question that we cannot
currently ask.

### 3.4 Things to take outright

- **Inline suppression.** Taken, and now implemented in the core rather than left to
  `textlint-filter-rule-comments`. For a linter that makes provisional claims, this was close to a
  requirement. Without it, a false positive can only be silenced by disabling the rule globally.
  Their `copy-ignore` line marker was the minimum viable form. What shipped adds a required reason,
  a range form, and a record of every withheld finding. See [suppression.md](suppression.md).
- **Per-category document thresholds.** Their `--strict` fails only when a category reaches a
  threshold of 2 hits. A single hit does not fail. That is the right shape for a heuristic with
  known false positives. Our CLI has an exit-code contract but no "fail if more than N of X".
- **Measured rates in rule metadata.** Their references carry rates. One example is "narrator
  explains the theme 77% of the time against 52% for humans". Rates like these make a heuristic
  auditable. We could not do this before. As of the candidate adjudication we can. Every candidate
  rule now has a measured precision on a real corpus. Those numbers belong in `RuleMetadata` next to
  `sourceRef`, not only in prose. See
  [provisional-rules.md](provisional-rules.md#measured-precision-of-the-candidate-heuristics).
- **Genre calibration.** Their `genre-calibration.md` selects which audits apply per genre. We have
  `appliesTo` over procedural and descriptive mode. We also have a `category` field on fixtures. But
  we have no per-genre applicability. Genre is orthogonal to mode. It would let a pack say "this
  rule applies to maintenance procedures, not to API reference".
- **Aspect-at-a-time evaluation.** They cite 95% issue detection when audits run one at a time,
  against 68% combined. Their structural pass is built around this result. Our semantic subsystem
  already does exactly this. It has eight narrow evaluators with one concern each. That is
  independent corroboration of a design choice we made on other grounds. It is worth citing in
  `docs/semantic-evaluators.md`.

---

## 4. What not to copy

Their scanners are line-based regex over raw text with no model of what is code. The consequence is
demonstrable. Given this file:

````markdown
Install the package before you start.

```js
const label = 'Setup — step one';
run(label);
```

The value is `a — b` in the table.
````

`copy_scan.py` reports an em-dash violation on the `const label` line. That line is inside a fenced
JavaScript block, in a string literal. Its guard is a prefix test for comment markers
(`^\s*(\*|//|/\*|<!--|#|>|\||```)`). A line beginning `const` does not match it. The inline-code
case on the last line is correctly suppressed. A separate pattern does that. The fenced block is not
suppressed.

This is the entire class of defect that the protected-region machinery of this repository exists to
eliminate. It is the argument for porting a taxonomy onto this engine rather than adopting their
tool. The engine has 30 detection passes over progressively masked text. It has exact offset
preservation. It has a content-versus-structural distinction. A new rule inherits all of these for
free.

The second thing not to copy is the unstructured judgement layer. Their audits are prose
instructions to a model. The instructions have no schema, no confidence and no calibrated threshold.
They have no ground truth. So a verdict cannot be validated, measured or refused. Our broker rejects
malformed, contradictory or out-of-range output. It records the model and the prompt version. It
separates model-reported confidence from operator-owned thresholds. Any taxonomy we import should
route through that, not around it.

---

## 5. Proposed sequence

**Out of scope here:** replacing the regex-based protected-region and structure scanner with a real
document parser. [Issue #25](https://github.com/Jamie-BitFlight/textlint-ASD-ai/issues/25) tracks it
separately. It is not sequenced in the list below. It carries different constraints. One is a
possible new dependency for the deliberately thin `core` module. One is an offset-contract
obligation to re-verify. One is measured evidence ([issue
#11](https://github.com/Jamie-BitFlight/textlint-ASD-ai/issues/11)) about what the current scanner
already gets wrong. So it is tracked on its own. It does not compete for priority with steps 1 to 7.
Those steps take the current document-analysis layer as given.

Ordered so each step is independently useful and none depends on resolving the licence question.

1. **Inline suppression in the core** is implemented.

There are three `ste-ai-ignore-*` HTML-comment directives. They are honoured in both `markdown` and
`text` documents. They need a reason. They refuse to act inside safety admonitions. Every withheld
finding is recorded in `AnalysisResult.suppressions` rather than discarded. See
[suppression.md](suppression.md).

2. **Block position in `RuleInput`** is small and enables position-sensitive rules of any kind.
3. **The `observation` diagnostic category** comes with the first document metrics.

The metrics are the distribution of sentence and paragraph length, and reading-level-adjacent
counts. They are directly useful for STE. Distribution drift is a controlled-language question that
we cannot currently express.

4. **Measured precision goes into `RuleMetadata`**, sourced from the candidate adjudication records
   so the numbers regenerate rather than rot.
5. **Per-category thresholds** go in the CLI exit-code contract.
6. **Genre** becomes a pack-declared applicability axis.
7. **`CorpusProfile`** is the cross-document input.

This is the largest change. Do it last. Do it only once there are document metrics worth comparing.

A humanizing pack is deliberately absent from this list. Steps 1 to 6 are what such a pack would
need to exist at all. Step 3 is what makes it more than a regex list. The licensing question should
be settled before any of that taxonomy is written down here.

---

## Attribution

humanizer-stack is MIT for its own work. Portions are under CC BY-SA 4.0 (Wikipedia WikiProject AI
Cleanup). Other portions are under MIT (`@blader/humanizer`,
`jcarterjohnson/vibecoded-design-tells`). No code or word list from it has been copied into this
repository. The StoryScope figures quoted above are as stated in its README. They have not been
independently verified here.
