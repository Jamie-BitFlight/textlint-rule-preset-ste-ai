# Architecture

## Shape

This is one npm package with six internal modules. The dependency direction between them is
enforced.

```
core            → (nothing internal)      domain types, offsets, protected regions, segmentation,
                                          rule contract, fix gate, runner
rule-pack       → core                    schema, loader, bundled provisional pack  [IMPORT BOUNDARY]
deterministic   → core, rule-pack         rule implementations
model-client    → core                    llama.cpp HTTP transport, cache      [NO RULE LOGIC]
semantic        → core, rule-pack,        broker, evaluators, prompt loader, response schema
                  model-client
analysis        → core, rule-pack,        composition root: analyseText / analyseTextDeterministic
                  deterministic, semantic
textlint        → core, rule-pack,        node ↔ core translation, preset       [NO RULE LOGIC]
                  deterministic, semantic,
                  analysis
fixture-tools   → core, rule-pack         manifest/annotation schemas, corpus validation
evaluation      → all except textlint     evaluator measurement (a leaf: nothing imports it)
cli             → all of the above        argument parsing and output formatting only
```

`evaluation` is its own module on purpose. It is not part of `fixture-tools`. To measure an
evaluator, it must run the real rule set and the real broker. So it needs almost every layer. The
library itself uses `fixture-tools` for corpus validation. Keeping `evaluation` separate lets
`fixture-tools` stay restricted to `core` and `rule-pack`.

The repository has no monorepo justification. A test enforces the boundaries instead of the package
topology. `test/architecture/module-boundaries.test.ts` parses every relative import in `src/`. It
asserts the direction. It also asserts these prohibitions:

- `core` imports no textlint package and performs no HTTP.
- `model-client` never imports `semantic`, `deterministic` or `rule-pack`.
- No file under `src/textlint` declares rule metadata or an options schema, and none builds a
  diagnostic.
- No file under `src/deterministic` touches `node:fs`, `node:http` or `fetch`.

## The offset contract

Everything downstream of parsing depends on one property. **An offset from any stage is valid in the
original source text.** The code keeps this true in one way. It never rewrites text. It only masks
it.

### Document reading: current implementation, and where it is going

The diagram below shows what `src/core/document.ts` runs today. It runs regex passes over
progressively masked text. A two-value flag selects the passes. The flag is `format: 'markdown' |
'text'`, which is the `DocumentFormat` type in `src/core/types.ts`. This is not the intended
permanent design. [Issue #25](https://github.com/Jamie-BitFlight/textlint-ASD-ai/issues/25) records
the cost.

`noun-cluster-candidate` has no confirmed defects among its reviewed candidates ([issue
#11](https://github.com/Jamie-BitFlight/textlint-ASD-ai/issues/11)). Its false positives come from a
line scanner. The scanner misreads a table cell. It misreads a `See [` link. It also misreads a
directive name followed by its title line. A real parser reads all three correctly.

The textlint kernel already parses the Markdown into an abstract syntax tree (AST). See the
`Document` handler in `createSteTextlintRule`, in `src/textlint/adapter.ts`. The handler discards
the parsed tree. It calls `getSource(node)`. Then it scans the string again with this same regex
machinery.

Prose is not part of that defect. Take the same three sentences written as one line. Take them again
as six soft-wrapped lines. They already produce byte-identical diagnostics. Segmentation works over
blocks, not physical lines. The weakness is specifically in structured constructs. It is not in
prose in general.

The stated direction (issue #25) is a pluggable `DocumentReader`. There is one implementation per
media type:

- A real parser reads Markdown.
- A minimal reader reads plain text.
- The interface stays open to reStructuredText (RST), HTML and docx readers later. Adding one needs
  no change below it.

The readers feed a prose checker that does not depend on the reader. The rule contract described
further down already qualifies as reader-agnostic. It reads only `sentence.masked` and
`sentence.words`. It never reads the raw document. Positions would then trace back through the
reader's own AST. They would not trace back through hand-rolled offsets.

This work is in progress on this branch. It is being implemented separately from this document.
Nothing below reflects that change yet. The pipeline that follows is what actually runs today.

```
raw text
  │
  ├─ extractProtectedRegions()      passes run in a fixed order over progressively-masked text,
  │                                 so a later pattern cannot match inside an earlier region
  │
  ├─ buildStructuralMask()          content regions masked, structural markers left visible
  │      └─ scanBlocks()            paragraphs, headings, list items, table cells, block quotes,
  │                                 each with mode (procedural/descriptive) and admonition register
  │
  ├─ maskRanges() → full mask       every opaque region masked
  │      └─ segmentSentences()      sentence-splitter over masked text, per block
  │             └─ tokenizeWords()  words from masked text, plus one synthetic word per
  │                                 content-bearing protected region
  │
  └─ AnalysedDocument               absolute ranges throughout
```

Masking replaces characters with `U+FFFD` and **preserves length exactly**. Newlines are never
masked. So line and column arithmetic is unaffected. A test asserts `maskedText.length ===
text.length`. This is why an index into a masked sentence is directly usable as a source offset. The
codebase has no translation table.

Two mask levels exist because they answer different questions:

| Mask       | Masks                | Used for                                     | Why                                                          |
| ---------- | -------------------- | -------------------------------------------- | ------------------------------------------------------------ |
| structural | content regions only | block scanning                               | the scanner needs `#`, `-`, `1.`, `\|` to find blocks at all |
| full       | every opaque region  | segmentation, word tokenising, rule matching | a rule must never read a literal as prose                    |

### Words versus literals

A protected region is one of two things. The distinction matters.

- **Content-bearing** regions include `inline-code`, `url` and `numeric-expression`. They also
  include `identifier`, `placeholder` and `quoted-literal`. Each becomes exactly one `Word` with
  `protectedKind` set. It **counts** toward sentence-length limits. A reader still has to read `25
  Nm`. No vocabulary list ever matches it.
- **Structural markup** regions are `list-marker`, `heading-marker`, `table-markup`,
  `emphasis-marker` and similar kinds. They produce no word at all.

Vocabulary rules filter on `protectedKind === undefined`. Length rules do not.

### Protected-region containment

The runner drops a diagnostic only when its span contains **no prose at all**. See
`pointsOnlyAtProtectedContent()`. Rejecting a diagnostic on mere _overlap_ is wrong. It was a real
defect. A sentence-length diagnostic can legitimately span a sentence that contains a quantity or an
inline code span. Overlap-rejection silently discarded those findings. A regression test covers
this.

## Rule contract

```ts
interface DeterministicRule<TOptions> {
  meta: RuleMetadata; // stable id, provisional/normative status, sourceRef, fixable…
  optionsSchema: ZodType<TOptions>; // must accept {}
  run(input: RuleInput<TOptions>): { diagnostics: Diagnostic[]; candidates: CandidatePassage[] };
}
```

Rules are pure. The same `AnalysedDocument` plus the same options gives the same output. Rules do no
input or output. They hold no state.

A rule does **not** get to decide these things:

| Concern                                | Enforced by                                          |
| -------------------------------------- | ---------------------------------------------------- |
| severity                               | `buildDiagnostic()` + the runner's severity override |
| whether a fix may be applied           | `gateFix()`, called by the runner for every fix      |
| whether it may read protected content  | `meta.inspectsProtectedRegions` + the runner         |
| whether `review-required` is reported  | the diagnostic policy                                |
| request ordering, concurrency, caching | the semantic broker                                  |

The runner applies these after the rule returns. So a rule cannot opt out of them.

## Diagnostic categories

There are five categories. They are deliberately distinct. A reader can then see how much weight a
finding carries.

| Category                      | Meaning                                                                                                                     |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `deterministic-violation`     | an exact trigger fired, with no inference                                                                                   |
| `probable-semantic-violation` | a model returned `violation` at or above the operator's threshold                                                           |
| `review-required`             | undecidable: a heuristic hit that was not adjudicated, or an `uncertain` verdict, or a passage the service could not decide |
| `suppressed-low-confidence`   | a `violation` below threshold, discarded (reportable)                                                                       |
| `infrastructure-failure`      | the tooling failed, so it is never a statement about the document                                                           |

## Semantic subsystem

Rules never issue HTTP requests. They emit `CandidatePassage` values. One `SemanticBroker` decides
whether to call a model. It also decides when and how often.

```
CandidatePassage[]
  │
  ├─ enabled? no  → every candidate becomes a `disabled` failure → review-required
  │
  ├─ evaluator selection (config.semantic.evaluators)
  ├─ deterministic work order (sorted by candidate id)
  ├─ buildEvaluatorRequest()   only the payload keys the evaluator declares are sent
  ├─ content-hash de-duplication   identical questions share one request and one cache entry
  ├─ cache lookup
  ├─ bounded-concurrency worker pool
  │      ├─ transport attempt, retried only for retryable transport faults
  │      ├─ validateSemanticResponse()  schema + range + contradiction checks
  │      └─ at most `maxRepairAttempts` (≤1) bounded re-ask restating the contract only
  └─ outcomes returned in the caller's original order
```

The hash covers the evaluator id, the prompt version, the model id and the temperature. It also
covers the rendered messages. These are all the inputs that can change the answer. Changing any of
them misses the cache. This is what makes cached runs reproducible and not merely fast.

### Why narrow evaluators

There is no request to "check this text against the whole scheme". Instead, eight bounded
classification tasks exist. Each has its own versioned prompt asset. Each has its own minimal
payload. A broad request cannot be measured. It cannot be calibrated. It cannot be traced back to a
rule. See [`semantic-evaluators.md`](./semantic-evaluators.md).

### Model output is never trusted

`validateSemanticResponse()` is the only way a response becomes a verdict. It rejects these cases:

- non-JSON text
- extra keys
- out-of-range confidence
- a reversed or out-of-bounds evidence span
- a mismatched rule id
- four kinds of self-contradiction: compliant-with-replacements,
  compliant-with-meaning-not-preserved, replacement-while-denying-meaning-preservation, and
  uncertain-at-very-high-confidence

Grammar-constrained decoding via `response_format: json_schema` is a convenience. It is not a trust
boundary. Validation runs regardless of how the text was produced.

## Autofix

There are two gates. Both are mandatory.

1. **`checkFixSafety(before, after)`** refuses any substitution that changes a digit, a negation, a
   modal verb or an ordering word.
2. **`gateFix()`** refuses a fix in any of the cases below.
   - Autofix is off.
   - The rule is not `fixable`.
   - The span sits in any admonition (`danger`, `warning`, `caution` or `note`).
   - The span overlaps a protected region.
   - A `semantic-gated` fix is not explicitly permitted.

`checkFixSafety` first normalises negative contractions. It also normalises register variants of
ordering words, such as `whilst` and `while`, or `prior to` and `before`. So the check compares
_relations_ and not spellings.

`autofix.allowInAdmonitions` is typed `z.literal(false)`. The refusal is explicit and testable. It
is not implicit.

A semantic rewrite needs more than that. It needs an **independent** `rewrite-equivalence` request.
The evaluator's own `meaningPreserved` flag is not enough. That flag comes from the same call that
proposed the change. Every protected literal in the span must also survive verbatim.

Overlapping fixes are refused **on both sides**. Precedence does not resolve them. Two rules can
disagree about the same characters. That is the situation where an automated edit is least
trustworthy.

## textlint adapter

The core analyses the document once per distinct effective configuration that a rule ends up with.
It does not analyse the whole run just once. Each textlint rule reports only the diagnostics that
carry its own id.

Consequences:

- The core applies protected regions, segmentation and the fix gate identically within each such
  analysis. A rule cannot disagree with a neighbour about what is code when both share a
  configuration.
- Diagnostics are reported against the `Document` node. Its range starts at 0. The relative padding
  that textlint wants equals the absolute offset that the core produced.
- Rules that have no rule-specific options of their own share one analysis. The same `shared`
  override must apply to them. They share at most one round of semantic requests too. A rule that
  sets its own options gets a separate analysis scoped to it. A rule with a different `shared`
  override also gets its own.

Some per-document configuration cannot be expressed per rule in textlint. This covers the rule pack,
the semantic service, the autofix policy and protected terminology. The core reads it from a shared
file. See [`configuration.md`](./configuration.md). Option layers merge key by key, lowest first.
The order is the shared file, then the `shared` override, then the rule's own textlint options.
Replacing an object wholesale would drop an `enabled: false` set by a lower layer. A test covers
this.

## Document reader — design note (implemented: the async `DocumentReader` interface below since removed)

**Status.** The note below predates the implementation. Nobody updated it once the work landed. The
work landed in pull request #32. A follow-on stage then wired the reader into `analysis`. Read the
note as a historical record of the reasoning. It does not describe today's `src/reader/` module.
Three things it proposed did not survive contact with the constraints that §3 and the code itself
already state:

- The `DocumentReader` interface and its `read(): AsyncIterable<TextUnit>` method (§1) were built
  exactly as drafted. They sat on `MarkdownReader` and `PlainTextReader`. They never gained a
  production caller. `analyseTextDeterministic` documents itself as performing no input or output.
  Existing callers rely on that contract. The other entry point of `analysis` is `analyseText`. It
  called the synchronous core of the reader. That core is `readMarkdownUnitsSync` and
  `readPlainTextUnitsSync`. They were added so that a synchronous caller had something to call.
  `analyseText` did not call `read()`. It had no reason to, because it never needed to be async. No
  caller actually awaited the interface. So the stated reason in §1 did not hold. That reason was
  that every caller already awaits. The `DocumentReader` interface and the two wrapper classes were
  removed (a ponytail-audit yagni finding). `readMarkdownUnitsSync` and `readPlainTextUnitsSync` are
  now the real public reader API, and the only one. Reintroduce an async seam when a reader that
  needs real input or output actually lands. A docx reader is one example. A remotely fetched
  document is another. At that point the "no input or output" contract of `analyseTextDeterministic`
  should drive the shape of the interface. This note should not.
- The plan in §7 lists "`analysis` wired to select a reader by `DocumentFormat` and iterate its
  units" as in scope. What was built is different. `src/analysis/analyse.ts` calls the synchronous
  functions above directly. It builds blocks from their output. See `readerBlocksFor` in that file
  and its doc comment. It does not iterate an `AsyncIterable`.

The rest of this section is otherwise still accurate. It covers the parser choice (§2), the
module-boundary reasoning (§3), the offset contract demonstration (§4) and everything after. The
code was implemented as described. The text below does not repeat or correct it again.

### 1. The `DocumentReader` interface and the text unit

```ts
/** One reader-recognised span of the document that the checker treats as a unit of judgement. */
export interface TextUnit {
  /** Stable within one `read()` call. Not stable across edits to the source — it is not a diff key. */
  readonly id: string;
  /** Reader-defined: `'paragraph' | 'heading' | 'list-item' | 'table-cell' | 'blockquote' | …`. */
  readonly kind: string;
  /** Offset into the ORIGINAL source text handed to `read()`. See §4 for how this is guaranteed. */
  readonly range: SourceRange;
  /** Raw source slice for `range`. */
  readonly text: string;
  readonly mode: TextMode;
  readonly admonition: AdmonitionKind;
  /** Nesting depth — heading level, list depth, blockquote depth. Same meaning as `TextBlock.depth`. */
  readonly depth: number;
}

export interface DocumentReader {
  readonly mediaType: DocumentFormat;
  /**
   * Async even though every v1 implementation is synchronous underneath. A reader for docx or a
   * remotely-fetched HTML document may need real I/O to produce its next unit, and there must be no
   * second interface for that later — every caller already awaits.
   */
  read(doc: SourceDocument): AsyncIterable<TextUnit>;
}
```

This is deliberately close to today's `TextBlock` in `src/core/types.ts`. It is not a rewrite of it.
`TextBlock` already carries `range`, `mode`, `admonition` and `depth`. A rule actually reads those
four fields. `TextBlock` does not carry `id` as a first-class value that the reader produces.
`TextUnit` must carry it.

Today the _rule_ builds the id of a candidate's diagnostic. The code is `` `${spec.meta.id}:${sentence.id}:${range.start}` ``. It is in
`src/deterministic/rules/candidate-rules.ts`. So the rule manufactures unit identity from a
`Sentence.id`. That id is just a counter. The task requires this: "on a unit's failure, the report
names which unit id failed and why". So the _reader_ must answer for the id. The rule must not.

`Sentence` (in `src/core/types.ts`) does not become `TextUnit`. Sentence segmentation is a
prose-level operation. It works _within_ the text of a unit. A paragraph is one sentence or several.
It is not a structural fact that the reader knows. The checker still needs sentence boundaries for
anything that reasons per sentence. `sentence-length-procedural` and `one-instruction-per-sentence`
are two examples. That segmentation step stays exactly where it is, in `src/core/segmentation.ts`.
It is fed by `unit.text`. Before, a block scanned out of regex-masked source fed it.

`words` is not carried on `TextUnit` either. Masking and tokenising happen after reading, over
`unit.text`. §6 gives the reason. They are not Markdown concerns.

### 2. Which parser, and why

**Recommendation: `@textlint/markdown-to-ast` (`15.7.1`). Do not add a fresh `remark` or `unified`
install.**

I checked this against the real package tree. I did not assume it.

- `@textlint/markdown-to-ast` is already resolved in `node_modules`. It is a dependency of
  `@textlint/textlint-plugin-markdown`. The `textlint` package depends on that plugin for its own
  Markdown support. Here `textlint` is a devDependency. Its peer range is `>=13`, and the peer is
  **optional** per `package.json`. So `@textlint/markdown-to-ast` is _not_ currently part of the
  runtime dependency graph of this package. `textlint` is optional. So an installer of
  `textlint-rule-preset-ste-ai` alone does not necessarily get it. Depending on it directly in
  `dependencies` is a real, new cost. It is not a free ride. I want to be honest about that. I will
  not claim that it costs nothing because it happens to be on disk in this dev tree.
- What it buys: a reader built on it uses the `TxtNode` shape from `@textlint/ast-node-types`. That
  package is already a real transitive runtime dependency, through `sentence-splitter`. A node
  carries `range: readonly [number, number]` and `loc`. The textlint kernel builds this same tree.
  The adapter throws it away today, as the paragraph above this section says. So the reader and the
  textlint integration share one node shape. There is no second tree convention (mdast) next to it.
- The version pinned inside `markdown-to-ast` is old. It uses `unified@9.2.2`, `remark-parse@9.0.0`
  and `mdast-util-from-markdown@0.8.5`. Current `remark` uses `unified@11`. I checked whether this
  matters for what this reader needs. The needs are offsets, node kinds and determinism. It does not
  matter. The position contract (`node.range`) has been stable across that whole range of versions.
  A parse is pure. It has no input or output. It has no clock. It has no locale dependence. The age
  would matter if this project wanted streaming or plugin composition from the modern `unified`
  ecosystem. It does not need that. The reader just walks a tree once.
- **Determinism, checked and not assumed:** two `parse()` calls over the same string produced
  byte-identical `JSON.stringify` output. I ran them directly against the installed copy in this
  tree. No further verification should be needed before relying on this claim. But I did not want to
  assert it from documentation.

The runner-up is a direct install of `unified`, `remark-parse` and `remark-gfm` at current major
versions. It gives the same offset guarantee. Its toolchain is more actively maintained. It has two
costs. A second, unrelated AST convention would live next to the one that `@textlint/kernel` already
builds. It also brings a larger, independent set of transitive packages. I would switch the
recommendation to this option in one case. That case is if the tie between
`@textlint/markdown-to-ast` and the release cadence of `textlint` turns out to be a problem in
practice. I have not checked it against that risk yet. I only checked it against the offset and
determinism requirements above.

**Plain text** needs no parser at all. Today `format: 'text'` only splits on blank lines. See the
`options.format === 'text'` branch in `src/core/structure.ts`. A `PlainTextReader` reproduces
exactly that. It uses a scan equivalent to `String.split(/\n{2,}/)`. It keeps real offsets. It adds
zero new dependencies. This is the "simplest reader that satisfies the interface" that the task
asked to keep working.

**The policy is general and explicit. It is not just true of the Markdown choice above. Every
`DocumentReader` is built on an existing, mature parsing library for its format. None is ever
hand-written.** This is the entire point of issue #25. The work replaces a hand-rolled stand-in for
a real parser. The stand-in is the regex scanner in `protected-regions.ts` and `structure.ts`.
Writing a second one for a different format would repeat the mistake in a new place. It would not
fix it.

This does not mean that the library choice for every future reader is settled. None of the following
are decisions. They are leads for whoever picks up issue #31 or the RST, HTML and docx readers.
Verify each one the same way that `@textlint/markdown-to-ast` was verified above. Do not assume
them.

- **TypeScript and JavaScript** (docstrings and JSDoc or TSDoc comments in source): use the
  TypeScript Compiler API (the `typescript` package). It gives a full AST and exact character
  positions. It already attaches JSDoc to the nodes it documents.
- **HTML**: use `parse5` or `htmlparser2`. Both track positions.
- **Python** (docstrings): this is the real wrinkle. The `ast` module of Python is authoritative.
  But it is a Python library. This project has zero non-npm runtime dependencies today. Using it
  means one of two things. One option is a Python subprocess. That is a genuine new deployment
  dependency. It is not just a `package.json` line. The other option is a JavaScript-native
  alternative. `tree-sitter` with a Python grammar is a credible candidate. It avoids the
  subprocess. It gives exact byte ranges by design. It is unverified against this project. It is a
  lead and not a choice.
- **RST**: `docutils` is the reference implementation. It is also Python-only. It raises the same
  subprocess question as above. Whether a JavaScript-native RST parser exists with the same fidelity
  is an open question. Nobody has checked it yet.
- **docx is a genuinely different case. It is not just another format to pick a parser for.** It is
  a zip archive of XML. It is not a linear text file. So "an offset into the original document" has
  no obvious meaning, as it does for every format above. Is it an offset into `word/document.xml`?
  Is it an offset into a reconstructed paragraph view assembled from several XML parts? Someone must
  answer that question before the offset contract in §4 even applies to a docx reader. The answer
  cannot come after. This is worth stating plainly. Then docx does not read as "one more format on
  the list". It is a different kind of problem than RST, HTML, Python or TypeScript and JavaScript.

A source-code reader (TypeScript, JavaScript or Python) is also a different _shape_ of reader from
the ones built here. Name this so that nobody designs against the wrong assumption. A Markdown, RST,
HTML or docx reader treats the whole file as prose-shaped. It walks its own tree directly. A
source-code reader must first parse the _host_ language. Then it must select the small subset of
nodes that carry prose. Examples are a docstring literal and a JSDoc-shaped comment. It must not
assume that most of the tree is a unit. This is filtering. It is not a different mechanism. A
docstring has its own internal convention. Examples are Google, NumPy or reST sections, and JSDoc
tags. Interpreting that convention into finer-grained units is a real refinement. It is separate.
Someone can add it later. It is not a blocker to emitting one `TextUnit` per whole docstring first.

The offset contract still has to hold for a source-code reader. It holds the same way it holds
everywhere else in this codebase. The reader masks per-line noise at the same length. Examples are
the leading indentation of Python and the leading `*` of JSDoc. The reader never strips it. I
checked this against something concrete. I did not assert it from principle. I was building
`MarkdownReader` for this note. A real gap surfaced that has exactly this shape. The _continuation_
line of a multi-line blockquote keeps its own `>` marker. The marker sits embedded verbatim inside
the text of the paragraph node. I verified it. `parse('> First line.\n> Second line.\n')` gives one
`Paragraph` node. Its text is `"First line.\n> Second line."`. The marker of the first line is
excluded. The marker of the second line is not.

The fix is deferred to whichever stage first builds masking for this reader. The fix is to mask that
embedded marker at the same length. It must not strip it. A single coordinate system survives for
exactly one reason. Nothing is ever deleted. It is only replaced. This is the same invariant that
`maskedText.length === text.length` already asserts for the pipeline that this reader replaces.

### 3. Where the module-boundary line sits

**Add a new top-level module, `src/reader/`, that `core` does not import. Do not change what `core`
is allowed to import.**

Here is the reasoning. I checked it against the actual enforcement. I did not check it against the
prose description of the enforcement. `test/architecture/module-boundaries.test.ts` has a dedicated
assertion. Its name is `'core imports no textlint package and performs no HTTP'`. It greps every
import specifier under `src/core` for the literal substring `textlint`. It fails if that substring
appears. The assertion was built, by name, to stop exactly what this feature would otherwise do to
`core`. The package name of `@textlint/markdown-to-ast` contains that substring. Landing the reader
in `core` does not "graze" this rule. It is exactly the case that the name of the rule describes.
Changing the rule would mean deleting one of the named prohibitions. The "Shape" section of this
document calls them out deliberately. It would not be an adjustment to an incidental detail.

A new `reader` module sidesteps that question. It does not answer the question by weakening the
rule.

```
reader          → core                    DocumentReader interface, TextUnit, MarkdownReader,
                                          PlainTextReader
```

- `reader` imports `core` for shared types. These are `SourceRange`, `TextMode`, `AdmonitionKind`
  and `SourceDocument`.
- `analysis` and `cli` gain `reader` in their `ALLOWED` entries. `core` does not change at all. None
  of its existing prohibitions needs editing. The assertion that "core depends on nothing internal"
  stays true. It is in `module-boundaries.test.ts`. It currently asserts that the edge list of
  `core` is empty. It stays meaningful. It does not become a rule with a carved-out exception that
  nobody reads twice.
- `textlint` (`src/textlint/`) is deliberately **not** given access to `reader` in this landing. The
  adapter still calls `analyseText` and `analyseTextDeterministic` of `analysis` on a raw string.
  See `getAnalysis` in `src/textlint/adapter.ts`. This lets the standalone CLI and the textlint path
  share one analysis pipeline. `reader` is used _inside_ `analysis`. It is not spliced into the
  kernel-AST handling of the adapter itself. A later change could let the adapter hand its own
  already-built kernel AST to the reader. That would avoid a second parse of the same document. It
  is a real and worthwhile optimisation. It is out of scope here. It would touch the contract of the
  adapter. This note deliberately does not propose to change that contract yet.

This is the smaller and more reversible of the two options posed. It costs one new entry in
`ALLOWED`. It costs zero changes to the rules of `core` itself. The alternative is to loosen `core`.
That costs rewriting a rule that exists specifically to prevent this. There would be no way to
partly un-rewrite it later if the choice turns out to be wrong.

### 4. The offset contract, demonstrated

The requirement is this. An index into the `text` of a unit must be a valid offset. It must point
into the _original_ source that the author has open. `positionAt` in `src/core/text.ts` and the
`locator` of textlint rely on the same guarantee today. See "The offset contract", above. I checked
this here against a real parse. I did not assert it.

```js
const { parse } = require('@textlint/markdown-to-ast');
const text = [
  '# Setup',
  '',
  '| Step | Action |',
  '| --- | --- |',
  '| 1 | Utilise the tool |',
  '',
  'See [the guide](./guide.md) before you continue.',
  '',
].join('\n');
const ast = parse(text);
```

Actual output, this run, this tree:

```
Document        range=[0,116]
  Header        range=[0,7]    "# Setup"
  Table         range=[9,65]
    TableRow    range=[9,26]   "| Step | Action |"
    TableRow    range=[41,65]  "| 1 | Utilise the tool |"
      TableCell range=[46,65]  " Utilise the tool |"
        Str     range=[47,63]  "Utilise the tool"
  Paragraph     range=[67,115] "See [the guide](./guide.md) before you continue."
    Str         range=[67,71]  "See "
    Link        range=[71,94]  "[the guide](./guide.md)"
      Str       range=[72,81]  "the guide"
    Str         range=[94,115] " before you continue."
```

`text.slice(47, 63) === 'Utilise the tool'` is true. `text.slice(94, 115) === ' before you
continue.'` is also true. Both compare directly against the original `text` string. There is no
translation table. There is no reparse. This is the exact defect class that issue #11 names. The
first case is a table cell. The `Str` child of `TableCell` isolates the prose of the cell from its
`|` markup automatically. The second case is a link. The `Str` after the `Link` node resumes at
offset 94. That is past the whole `[text](dest)` construct. Nothing of the syntax of the link leaks
into it.

A `TextUnit` built from either of these nodes carries `range` values that come from walking the AST.
Every one of them is already an offset into `text`. The guarantee holds by construction. It holds
the same way it holds today by never rewriting. Today the code only masks.

I checked determinism the same way. Two `parse(text)` calls over the identical string, this run,
produced byte-identical `JSON.stringify` output.

### 5. `src/core/protected-regions.ts` and `src/core/structure.ts`

**Neither file is a clean deletion. Both split. Only part of each goes away.**

I checked every pass in both files against what the AST gives for free. I did this before writing
this. I did not assert that the files are simply obsolete.

**Retired.** These are fenced and indented code. They are front matter, HTML blocks and inline HTML.
They are reference definitions, link and image destinations and autolinks. They are tables, headings
and lists. They are also blockquotes, footnotes and emphasis markers. The matching passes are:

- `frontMatterPass`
- `fencedCodePass`
- `htmlCommentPass`
- `htmlBlockPass`
- `indentedCodePass`
- `referenceDefinitionPass`
- `inlineCodePass`
- `linkDestinationPass`
- `autolinkPass`
- `tableMarkupPass`
- `headingMarkerPass`
- `blockquoteMarkerPass`
- `listMarkerPass`
- `footnotePass`
- `htmlInlinePass`
- `emphasisMarkerPass`

All of them are in `src/core/protected-regions.ts`. This is Markdown structure. A real parser gives
it as node types and exact ranges. That is the entire premise of this change.

**Not retired — moved.** These are credentials, quoted literals, approved terms and extra user
patterns. They are placeholders and shell command lines. They are file paths and config-key or value
fragments. They are also code-shaped identifiers and quantities with units. The matching passes are
`credentialPass`, `quotedLiteralPass`, `approvedTermPass` and `extraPatternPass`. The others are
`placeholderPass`, `shellCommandPass`, `filePathPass` and `configFragmentPass`. The last are
`identifierPass` and `numericPass`. These are plain regex over _prose text_ that is already
structurally masked. They are not Markdown syntax. I confirmed this by reading each one. Take
`shellCommandPass` as an example. It matches `/^[ \t]{0,3}[$#][ \t]+\S.*$/gm` against masked text.
Nothing in it is about Markdown. These passes apply identically to three kinds of text. One is the
text of a table cell. Another is the text of a list item. The third is the paragraph of a plain-text
document. So they belong beside the checker. They apply per `TextUnit.text`. They do not belong
inside the reader.

One pass is also in this bucket but is not interchangeable with the rest. It is
`corroboratedConstantPass` in `src/core/protected-regions.ts`. It protects a bare all-caps token,
such as `LLVM` or `ON`. It does so under one condition. A naming-shaped pass must already have
recognised a region elsewhere in the same document. That region corroborates the token. Unlike the
other passes named above, it depends on order. It consults `priorRegions`. These are the regions
that earlier naming-shaped passes already produced within the same `extractProtectedRegions` call.
Those passes are `configFragmentPass`, `identifierPass`, `quotedLiteralPass` and `approvedTermPass`.
The passes of kind `product-identifier` also count. So it cannot run standalone the way the rest of
this bucket can. It is last in both `MARKDOWN_PASSES` and `PLAIN_TEXT_PASSES`. That placement is
load-bearing. It is not incidental. The pass must run after every pass whose output it reads.

**Probably retired, not yet confirmed.** These are bare URLs and emails in prose, outside Markdown
link syntax. The passes are `urlPass` and `emailPass`. `@textlint/markdown-to-ast` carries
`remark-gfm` as a dependency. That package recognises bare autolinks as `Link` nodes without `[]()`
syntax. The autolink-literal extension of GitHub Flavored Markdown (GFM) does this. Two outcomes are
possible. The extension may be wired on in the default configuration of this specific parser. Or the
passes may need to stay as a prose pattern, at least for plain-text documents. The implementation
stage needs to verify this against a real parse before anyone trusts the claim. I flag it here. I do
not assert it.

**Not addressed by this parser at all.** This is math, with `mathPass`. Math has no standard
CommonMark representation. `mathPass` may need to stay as a prose pattern whatever the parser,
unless someone deliberately adds a math extension. I have not verified this either way yet.

The corollary is this. The work is not "delete two files, add one dependency". It is a split in
three steps. Delete the Markdown-structural half of `protected-regions.ts`. Delete all of the block
scanning in `structure.ts`. Move the prose-pattern half of `protected-regions.ts` so that it runs
over `TextUnit.text`. It runs wherever the checker layer ends up living. The earlier claim in this
document said the checker layer is closer to reader-agnostic than the reader is. That claim already
anticipated this. It undersold it slightly. The prose-pattern passes were never reader logic in the
first place. They were just filed in the same source file as the passes that are.

**One concrete interaction with the suppression feature turned up while checking the above. Nobody
asked for it. It is worth flagging now and not at implementation time.** `src/core/suppressions.ts`
must tell an HTML _comment_ from other raw HTML. Today it uses a dedicated protected-region kind,
`'comment'`. That is `htmlCommentPass` in `src/core/protected-regions.ts`. `isLiveDirectiveComment`
matches on it exactly. `@textlint/markdown-to-ast` does not produce a distinct comment node. I
parsed `<!-- a comment -->\n\nProse.\n`. I got a single `Html` node that covers the comment. The
node looks the same as any HTML block that is not a comment.

This is a small gap, and it is containable. The AST still gives the exact byte range. Testing the
raw slice of that range against `/^<!--[\s\S]*-->$/` recovers whether the `Html` node is a comment.
It needs no new node kind. But it is a real seam between this work and the suppression feature just
finished. It is worth a test in whichever stage first touches the assumptions of
`isLiveDirectiveComment`. Do not assume that the migration is neutral about comment shape.

### 6. Issue #11's ground truth (`fixtures/verdicts/`)

I checked this and did not assume it. There are 4 reviewer files. There are 18 source documents in
`fixtures/original/`. Verdicts are keyed by `(ruleId, span, quote)`, exactly as described. One
example is `{"passageId":"passive-voice-candidate:s3:399","span":{"start":399,"end":409},"quote":"is
deleted",...}` in `fixtures/verdicts/reviewer-d.json`.

**Suppose migrating a document to the new reader moves any span that the corpus already covers. That
is a trigger to re-review every verdict keyed against that document. A span-remapping script should
not paper over it.** A verdict is a judgement about one specific quoted passage. The reviewer named
on the record recorded it. These are agent runs, per `reviewerKind`. See
[`fixtures.md`](./fixtures.md#how-the-adjudication-was-run). Suppose the new reader reports the
"same" finding two characters to the left. A cause could be that the leading space of a table cell
is now excluded from its `Str` child. The old regex scanner included it. Then the quote that the
reviewer judged may no longer be the quote that the tool now reports. Silently rewriting `span` to
match would assert something false. It would claim that the reviewer verified something they did not
look at.

Here is the concrete plan, if this is approved:

1. Before switching the family of a fixture document over, run both readers against it.
2. Diff every `(ruleId, range)` pair that the deterministic rules produce.
3. Treat every verdict keyed to a document with a changed span as needing re-review, and never
   auto-remap it.

This should surface as a small number of documents. Only the documents with the structures that
issue #11 named should be affected. Those are tables, links and directive-plus-title constructs. It
should not affect all 18 documents. But that is a claim to verify against the real diff when the
migration actually runs. It is not a claim to state now.

### 7. Explicit v1 scope

**In scope for a first landing:**

- The `DocumentReader` interface and the `TextUnit` type in `src/reader/`.
- A `MarkdownReader` on `@textlint/markdown-to-ast`. The `unified` and `remark` runner-up applies
  instead if the concern in §2 is resolved against it.
- A `PlainTextReader` with no dependencies.
- The `analysis` module wired to select a reader by `DocumentFormat` and iterate its units.
- The migration of the Markdown-structural half of `protected-regions.ts` off. The same for all of
  the block scanning in `structure.ts`. The prose-pattern half moves. It is not deleted.
- The suppression-comment seam in §5, tested explicitly. A failing test must not be how anyone
  discovers it.
- The fixture re-review process in §6, run against the real corpus. Report its actual result. Do not
  assert in advance that no spans moved.

**Explicitly out of scope, stubbed behind the same interface:**

- RST, HTML and docx readers. The interface is shaped so that adding one later means implementing
  `DocumentReader` and registering it by `DocumentFormat`. It needs no change below that line. None
  of the three is implemented. `DocumentFormat` itself is not extended for them in this landing. It
  is in `src/core/types.ts` and is currently `'markdown' | 'text'`. A reader that is not backed by a
  real parser yet is not stubbed as a fake pass-through either. It is better to leave the format
  unsupported. A reader that silently reports wrong positions for an unimplemented format is worse.
- The adapter optimisation in §3. It would reuse the AST that the textlint kernel builds. A second
  parse would not be needed.
- Any change to `DiagnosticCategory`. Any change to the suppression directive syntax. Any change to
  the public shape of the rule contract (`meta`, `optionsSchema`, `run`). This is a reader change.
  It is not a rule-contract change. The existing test suite passing unmodified is exactly what would
  show that this boundary held.

### Gate

No implementation starts from this note alone. The reviewing party reads this against the real
source. It replies "proceed" or with specific pushback. This is the same as for any other change on
this branch. This section makes no claim to have settled that already.
