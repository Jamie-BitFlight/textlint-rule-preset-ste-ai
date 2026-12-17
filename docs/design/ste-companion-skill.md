# Companion skill and chat-reply hook

Status: design proposal. This document changes no product code.

## Goal

The user wants every agent to write controlled English by default. This covers files and chat replies. Two parts must agree:

- A companion skill teaches the agent what to write. The aim is a first draft with no findings.
- The linter runs from a hook on agent output. It gives fast and exact feedback when the agent slips.

A false block or a slow check makes the hook useless. A rule that the skill does not teach blocks the agent for something that it never learned.

The draft skill is in `.claude/skills/ste-ai-companion/`. This report gives the evidence for its content and the work that the hook needs.

## Method

All measurements below come from commit `f15ba02` on the `main` branch, on 9 December 2026. The toolchain came from the pinned Vite+ version:

```bash
npx -y -p vite-plus@1.9.0 vp install --frozen-lockfile
node_modules/.bin/vp pack
```

The samples were chat replies of six kinds:

- Short answers.
- Bullet summaries.
- Replies with code.
- Replies with a numbered procedure.
- Long explanations.
- Replies that quote errors and paths.

Each sample went through the repository's own configuration:

```bash
node_modules/.bin/textlint .tmp/research/samples/<sample>.md
```

The samples are not committed. The quoted text in the tables below is the exact input. The timing values are single-machine values. Treat them as an order of magnitude, not as a benchmark.

## 1. Best-practices summary

The source is the Agent Skills guide `skill-creation/best-practices.md`. The guide links three pages for more detail, and this review read them too: `specification.md`, `skill-creation/optimizing-descriptions.md` and the headings of `skill-creation/evaluating-skills.md`. The guide does not mark any linked page as required.

| Rule | Quote | Section | Effect on this skill |
| --- | --- | --- | --- |
| Give only what the agent lacks | `Focus on what the agent wouldn't know without your skill` | Spending context wisely | The skill gives the linter's own shapes and traps. It does not teach general grammar. |
| Cut what does not change behaviour | `Would the agent get this wrong without this instruction? If the answer is no, cut it.` | Add what the agent lacks | Each skill line maps to a rule or to an observed false block. |
| Keep the body small | `keeping SKILL.md under 500 lines and 5,000 tokens` | Structure large skills with progressive disclosure | The body is well below that limit. The long word list is in a reference file. |
| Say when to load a reference | `Read references/api-errors.md if the API returns a non-200 status code` | Structure large skills with progressive disclosure | The skill says when to read `references/word-list.md`. |
| Defaults, not menus | `pick a default and mention alternatives briefly` | Provide defaults, not menus | One reply shape and one fix per rule. |
| Gotchas carry the most value | `The highest-value content in many skills is a list of gotchas` | Gotchas sections | The skill lists the false blocks found in this study. |
| Keep gotchas in the body | `Keep gotchas in SKILL.md where the agent reads them before encountering the situation` | Gotchas sections | The gotchas are in `SKILL.md`, not in a reference. |
| Give a template | `agents pattern-match well against concrete structures` | Templates for output format | The skill has a chat reply template. |
| Validate in a loop | `do the work, run a validator ..., fix any issues, and repeat until validation passes` | Validation loops | The skill ends with a lint loop. |
| Use real material | `Effective skills are grounded in real expertise` | Start from real expertise | The content comes from the rule code and from real lint runs. |
| Refine with real runs | `Run the skill against real tasks, then feed the results ... back into the creation process` | Refine with real execution | Section 6 has an evaluation step. |
| Name rules | `Must match the parent directory name` | Specification, `name` field | The name is `ste-ai-companion`. |
| Description limit | `Must be 1-1024 characters` | Specification, `description` field | `test/architecture/skill-pack-summary.test.ts` checks this limit. |
| Imperative trigger | `Use imperative phrasing` and `Err on the side of being pushy` | Optimizing skill descriptions | The description starts with `Use this skill` and says to use it when the user does not name the linter. |
| Near-miss negatives | `The most valuable negative test cases are near-misses` | Optimizing skill descriptions | The description excludes code and quoted output. The trigger test set must include these cases. |

## 2. Companion skill design

### Name and trigger

The name is `ste-ai-companion`. The description tells the agent to load it before any English prose for a person. This covers chat replies, Markdown files and commit messages. It also covers pull request (PR) text and code comments. The description excludes code, quoted error output, copied text, prompts to subagents and subagent reports.

### File layout

- `SKILL.md` has the shapes, the reply template, a generated limits block, a lint loop and the gotchas.
- `references/word-list.md` has every pack entry. The skill tells the agent to read it when a formal word or a long phrase is in doubt.

### Draft

The full draft is in `.claude/skills/ste-ai-companion/SKILL.md`. This report does not copy it, because a copy goes stale. The draft teaches these points:

- One statement in each sentence. Subject, verb, object. Active voice.
- One action in each instruction. One sentence in each numbered step.
- A description starts with its subject, so the linter does not read it as an instruction.
- No contraction and no slash between words.
- No semicolon, exclamation mark or ellipsis.
- An abbreviation gets its full term at first use in a new file or on a new subject. A term that the reader already uses needs no introduction. The introduction goes in a description, because an instruction cannot contain parentheses.
- All literal text goes in a code span or a fenced block. This includes paths, commands, tool names, error text and bad examples.

Run this command to check the draft. It must report no `error` line. The `info` lines are `review-required` candidates, and they do not block.

```sh
node_modules/.bin/textlint .claude/skills/ste-ai-companion/SKILL.md .claude/skills/ste-ai-companion/references/word-list.md
```

The first draft failed with 44 errors. Two of those errors taught the gotchas in the final draft:

- The linter checks text in double quotes. A bad example such as "Open the file and add the entry." fails `one-instruction-per-sentence`. All examples moved into backticks.
- A list item that ends with `."` or with a backtick after a full stop fails `list-instruction-structure`. The check in `listInstructionStructureRule` tests only the last character.

### Where it ships

The canonical copy belongs in the plugin, as `skills/ste-ai-companion/`. A project that loads the plugin then gets the skill and the hook together. This repository can then use the plugin skill in place of a second copy under `.claude/skills/`.

The existing `ste-ai-prose-style` skill covers only this repository's own docs. It has rules that apply only here, such as `vp fmt` and no hard wrap. It must not repeat the companion's rules. It must point to the companion skill and keep only the repository-specific lines.

### How it stays in sync

The skill must not hold hand-copied rule data. The plan has three parts:

- **Generator.** A script under `scripts/` writes the block between the `BEGIN GENERATED` and `END GENERATED` markers in `SKILL.md`. It also writes `references/word-list.md`. The source is `provisionalRulePack` and the `ste-ai rules --json` catalog.
- **Drift test.** A test runs the script in memory and compares the result with the committed files. This is the same model as `test/architecture/doc-pack-control-surface.test.ts`.
- **Coverage test.** A second test reads each rule id from `deterministicRuleIds`. Each id must appear in a list of rules that the skill teaches or in a list of rules that it does not teach. A new rule then fails the build until someone decides what the skill says about it.

The generator, the drift test and the coverage test are committed. `scripts/write-skill-pack-summary.ts` writes both files from `scripts/lib/skill-pack-summary.ts`. `test/architecture/skill-pack-summary.test.ts` fails when a committed file and the renderer disagree. The coverage test reads the rule column of the table in section 3. It fails when that column and `deterministicRuleIds` disagree. Each row says what the skill teaches for its rule.

## 3. Skill-linter agreement

| Rule | What the linter checks | What the skill teaches | Gap today |
| --- | --- | --- | --- |
| `sentence-length-procedural` | Grade level of an instruction | Short sentences, one action | None |
| `sentence-length-descriptive` | Grade level of a description | Short sentences, one statement | None |
| `unapproved-vocabulary` | Words from a closed list | Generated list of replacements | The linter misses other word forms. `utilized` and `commences` pass. |
| `preferred-terminology` | A short list of spelling choices | In the reference file only | None. The list is short and rare in chat. |
| `no-contractions` | A closed list of contractions | No contractions at all | The skill is stricter. `I'm`, `I've`, `I'll` and `Here's` pass the linter. |
| `punctuation-constraints` | The checks in `punctuationConstraintsRule` | The same list | The slash check blocks `Write/Edit` outside backticks. The skill teaches backticks. |
| `no-repeated-words` | A doubled word | Not taught | None. An agent seldom makes this error. |
| `abbreviation-introduction` | Off by default. First use without its full term. | Full term at first use in a new context | None while the rule is off. See section 4. |
| `number-unit-format` | Space between number and unit | One line | None |
| `list-instruction-structure` | Item punctuation, item capitals, sentences per step | The same three shapes | The punctuation check fails an item that ends with a closing quote or backtick. |
| `one-instruction-per-sentence` | Two verbs joined by `and`, `or` or `then` | One action in each instruction | The linter makes errors in both directions. See section 4. |
| `passive-voice-candidate` | Candidate only, `info` | Active voice | None. It does not block. |
| `noun-cluster-candidate` | Candidate only, `info` | Not taught | None. It does not block. |
| `ambiguous-pronoun-candidate` | Candidate only, `info` | Not taught | None. It does not block. |

Two rules conflict with each other. `abbreviation-introduction` asks for `Full Name (ABC)`. `punctuation-constraints` refuses parentheses in an instruction. An instruction therefore cannot introduce an abbreviation. The skill tells the agent to introduce the term in a description.

## 4. Rule changes for a chat-reply hook

### Observed results

Each row is one sentence from a sample reply, with the result on `main`.

| Input | Rule | Result | Kind |
| --- | --- | --- | --- |
| `Let me know if you'd like me to open a PR!` | `no-contractions`, `abbreviation-introduction`, `punctuation-constraints` | Three errors | Correct, but `PR` is noise in chat |
| `Here's what I changed:` | none | Passes | Missed finding |
| `I'm done. I've pushed it. I'll check later.` | none | Passes | Missed finding |
| `I utilized a quick workaround in order to unblock you` | `unapproved-vocabulary` on `in order to` only | One error | `utilized` is a missed finding |
| `The proposed fix commences on Monday.` | none | Passes | Missed finding |
| `Replace the gasket and seal.` | `one-instruction-per-sentence` | Error | False block, already reported for PR 132 |
| ``Open `.claude/settings.json` and add the hook entry.`` | none | Passes | Missed finding |
| `Open the settings file and add the hook entry.` | `one-instruction-per-sentence` | Error | Correct |
| ``Run `vp test`, check the output, and fix any failures.`` | none | Passes | Missed finding |
| `Run the tests, check the output, and fix any failures.` | `one-instruction-per-sentence` | Error | Correct |
| `3. Run /hooks to confirm it loaded. If it does not appear, check the JSON syntax.` | `list-instruction-structure` | Error | Correct, and the message names the fix |
| `- removed the old readFiles helper, which was dead code` | `list-instruction-structure` | Two errors | Correct |
| `Use the LLM to summarise the PR, then post it in the GitHub UI.` | `abbreviation-introduction` three times | Three errors | Noise in chat |
| `The KPI and SLO numbers are in the doc.` | `abbreviation-introduction` twice | Two errors | Correct for a file, noise in chat |
| `Use Write/Edit for files.` | `punctuation-constraints` | Error | Correct, the fix is backticks |
| ``textlint reported `Error: ENOENT ...` `` | none | Passes | Correct, the code span is protected |
| `See /home/user/project/src/main.ts for details.` | none | Passes | Correct |
| `Press key A. Then press key B. Contact Dr. Smith for help.` | none | Passes | Correct on `main` |
| `Always-on checks run on every write.` | none | Passes | Correct on `main` |

The two missed findings on inline code come from mode detection. The sentence ``Open `.claude/settings.json` and add the hook entry.`` passes. The same sentence with plain words fails. The code span after the verb changes how `sentenceOpensImperative` reads the sentence. The JSON output for the plain sentence has `firstVerb: open`. The code-span sentence has no finding at all. This report did not trace the exact cause.

The `info` candidates were on almost every sample. An example is `Pronoun with 5 possible antecedents`. None of them told the agent what to write.

### Decisions

| Rule | Chat decision | Reason |
| --- | --- | --- |
| `sentence-length-procedural` | Keep | Real and actionable. |
| `sentence-length-descriptive` | Keep, change the message | The message says `Split it`. It must also name a split point, such as the first `, and`, `;` or `which`. |
| `unapproved-vocabulary` | Keep, add word forms | Add `-s`, `-ed`, `-ing` and `-ation` forms for the verbs in the pack. The message already gives the fix. |
| `preferred-terminology` | Keep | Low noise. |
| `no-contractions` | Keep, add entries | Add these forms: `I'm I've I'll I'd here's he's she's who's where's how's shan't ain't`. |
| `punctuation-constraints` | Keep | All observed hits were real. |
| `no-repeated-words` | Keep | No observed noise. |
| `abbreviation-introduction` | Done: off by default | Each reply is a new document, so `PR` failed in every reply. The user decided to turn the rule off by default (PR 186). A reader who does not know a term can ask. The skill tells the agent to introduce a term at first use in a new context. |
| `number-unit-format` | Keep | No observed noise. |
| `list-instruction-structure` | Keep, fix one check | Treat a closing quote or backtick after the full stop as a full stop. |
| `one-instruction-per-sentence` | Demote to `warning` in chat until fixed | It blocks `Replace the gasket and seal.` It misses instructions with a code span after the verb. After the fix it goes back to `error`. |
| `passive-voice-candidate` | Drop in chat | `info` only, no fix in the message. PR 132 turns it off by default. |
| `noun-cluster-candidate` | Drop in chat | The same reason. |
| `ambiguous-pronoun-candidate` | Drop in chat | The same reason. |

### Message wording

Each message must say what to write. Most rules already do this. The hook must remove the `[deterministic-violation][provisional]` prefix, because the agent cannot act on it. Each line must show the sentence and the fix.

| Rule | Message today | Proposed message |
| --- | --- | --- |
| `one-instruction-per-sentence` | `This instruction contains two actions ("Open" and "add"). Write one instruction in each sentence.` | `Two actions. Write: "Open the settings file." "Add the hook entry."` The rule knows the conjunction position, so it can give the split as a suggestion. |
| `sentence-length-descriptive` | `... grade level of 20.5 (44 words); the configured limit is grade 8. Split it into shorter, simpler sentences.` | `Too long for grade 8. Split at "; however," and at ", which".` |
| `abbreviation-introduction` | `"KPI" is used before it is introduced. Write the full term followed by "(KPI)" at the first use.` | `"KPI" has no full term. Write the full term, then "(KPI)", in a description sentence.` |
| `list-instruction-structure` | `Numbered step 3 contains 2 sentences; the limit is 1. Give each action its own step.` | `Step 3 has 2 sentences. Move "If it does not appear, check the JSON syntax." to its own step.` |
| `punctuation-constraints` slash | `A slash between words is ambiguous. Write "or", "and", or two sentences.` | The same text, then: `Put a name such as Write/Edit in backticks.` |

## 5. Hook design

All hook facts below come from the Claude Code hooks reference at `https://code.claude.com/docs/en/hooks`, fetched on 9 December 2026.

### No hook can stop the user from seeing a reply

The reference gives three facts that limit the design:

- `Stop` runs `when the main Claude Code agent has finished responding`. The reply is on the screen by then.
- `MessageDisplay` runs `while an assistant message streams to the screen`. It can change only what is on the screen. The reference says `Claude never sees the replacement` and `MessageDisplay hooks have no decision control`.
- `Stop` input has `last_assistant_message`, which `contains the text content of Claude's final response`.

So the chat hook cannot hide a bad reply from the user and also tell the agent. The design below fixes the agent's next reply. It does not prevent the first one.

A `MessageDisplay` hook could hold back each batch and show the text only at the final batch. That would hide a bad reply. It would also remove streaming, and the agent would still see the original text. This report did not test it. It is an option for a later experiment, not part of the plan.

### Events

| Text | Event | Input field | Notes |
| --- | --- | --- | --- |
| Final chat reply | `Stop` | `last_assistant_message` | `decision: "block"` with a `reason` makes the agent continue. |
| Subagent report | None | None | Not checked. The user decided that the rules must not affect subagents. The hook does not check subagent reports, and the skill description excludes them. |
| File write | `PreToolUse` on `Write` and `Edit` | `tool_input` | The existing hook. It stays. |
| Commit message | `PreToolUse` on `Bash` with `if: "Bash(git commit *)"` | `tool_input.command` | The hook must parse `-m` and `-F` values. On any parse doubt it allows the call. |
| Pull request text | `PreToolUse` on `Bash` with `if: "Bash(gh pr create *)"`, and on the GitHub tool for a new pull request | `tool_input` | Same rule for parse doubt. |

### Two feedback modes

The `Stop` reference says that `additionalContext` also continues the conversation. A `Stop` hook therefore has no quiet advisory mode. The design offers two modes:

- **Correct now.** The `Stop` hook returns `decision: "block"` with the findings. The agent writes a corrected reply. The user sees two replies.
- **Learn for next time.** The `Stop` hook writes the findings to a file for the session and exits with no output. A `UserPromptSubmit` hook adds the findings as `additionalContext` on the next prompt. The user sees one reply, and the agent learns before the next one. This mode costs no extra turn.

The default is the first mode. The user chose it. The first reply stays on the screen, and a corrected reply follows it. A project can choose the second mode.

### Loop control

- The hook reads `stop_hook_active`. When it is `true`, the hook exits 0 with no output. So the agent gets one correction at most.
- Claude Code also has its own limit. The reference says `after stop hooks have continued the turn eight times in a row, Claude Code overrides the next block`.
- The hook skips a reply that has no prose outside code blocks.

### Fail open

Every error lets the reply stand. A missing package, a bad configuration, a timeout and bad output all exit 0. The reference says a timed-out hook `renders no decision`. The hook must also set its own internal timer below the `timeout` field, so that it ends cleanly.

### Input to the linter

The CLI reads only files today. `src/cli/main.ts` calls `readFileSync` for each path. The chat hook needs text from standard input.

- Add `ste-ai lint --stdin` with an optional `--stdin-filename`. The name selects the format and any per-file settings.
- Ship a chat profile as a normal shared configuration file, for example `config/chat.json`. It sets the decisions in section 4. It needs no new option.
- PR 184 adds `overrides`. With overrides, a project can tune the chat profile by file name, such as `**/*.chat.md`. The chat profile does not depend on PR 184.

The chat hook must call the ste-ai engine, not textlint. A chat reply has no project file, so the nearest `.textlintrc.json` does not apply to it. The engine also avoids a second process.

### Latency

Measured on this machine, warm disk cache:

| Path                                                | Wall time        |
| --------------------------------------------------- | ---------------- |
| `textlint` on a one-line reply, first run           | 1.05 s           |
| `textlint` on a one-line reply, repeated runs       | 0.88 s to 0.90 s |
| `ste-ai lint` on a one-line reply                   | 0.79 s to 0.88 s |
| Engine import in one process                        | 687 ms           |
| First analysis of a one-line reply after import     | 291 ms           |
| Later analyses of short replies in the same process | 6 ms to 43 ms    |
| Existing write hook, new file                       | 1.2 s            |
| Existing write hook, edit to `README.md`            | 3.0 s            |

The commands were these:

```bash
TIMEFORMAT='%R s'; time node_modules/.bin/textlint .tmp/research/samples/r1-short.md
time node dist/cli/main.js lint .tmp/research/samples/r1-short.md
node .tmp/research/bench.mjs .tmp/research/samples/r1-short.md README.md
time node hooks/block-noncompliant-prose.cjs < .tmp/research/p-edit.json
```

Process start and module load cost most of the time. The analysis of a short reply costs less than 50 ms. The budget for the `Stop` hook is 1.5 s at the 95th percentile. A new process for each reply meets that budget today. PR 132 removes the `compromise` and `wink-nlp` libraries, so the import must get faster. This report did not measure PR 132. If the budget fails, a long-lived worker can keep the engine in memory. That adds process management, so it comes last.

### What the hook returns

The `reason` text must be short and exact. One line for each finding, with at most 10 lines. The reference caps the text at `10,000 characters`.

```text
ste-ai found 2 problems in your last reply. Rewrite only these sentences.
1. "Let me know if you'd like me to open a PR!"
   - no-contractions: write "you would".
   - punctuation-constraints: end with a full stop.
```

The reference advises factual text, not system-style commands, in `additionalContext`. The second mode must therefore say `Your last reply had these findings` and not `You must`.

## 6. Prioritised plan

The steps are in order. Each step has a test that must pass before the next step starts. PR 184 is not a dependency of any step. It helps a project tune the chat profile by file name after step 3.

### Step 1: accuracy fixes for the chat path

Dependency: PR 132, because PR 132 rewrites the tagger and the vocabulary scanner.

The scope is the four PR 132 review findings and the code-span miss in `one-instruction-per-sentence`. It also covers the new contractions, the word forms and the closing-quote list check.

Acceptance: each row of the table in section 4 is a fixture with the expected result.

### Step 2: standard input for the CLI

Dependency: none.

Acceptance: `printf "It's done.\n" | ste-ai lint --stdin --json` reports `no-contractions`. The exit codes match the exit codes for a file.

### Step 3: chat profile

Dependency: none. The profile is a shared configuration file.

Acceptance: the samples in section 4 give no candidate finding.

### Step 4: agent message format

Dependency: none. The work is a `--format agent` output with the shape in section 5.

Acceptance: a snapshot test covers each rule. No output line is without a fix.

### Step 5: chat hook

Dependency: steps 2, 3 and 4. The plugin gets the `Stop` hook in the first mode. The `UserPromptSubmit` hook is needed only for the second mode.

Acceptance: tests cover `stop_hook_active`, a reply with only code, a timeout and a missing package. The hook exits 0 in each failure case.

### Step 6: skill generator and drift test

Dependency: none.

Acceptance: the drift test fails when one pack entry changes. The coverage test fails when a new rule has no entry.

Status: done. A change to `maxSentencesPerProceduralStep` makes the drift test fail. A rule id that is missing from the section 3 table makes the coverage test fail.

### Step 7: skill evaluation

Dependency: steps 5 and 6.

The trigger test from the guide uses about 20 queries with near-miss negatives. The output test counts how often a first reply passes the hook, with the skill and without it. `evals/ste-companion/` holds the output test. It compares the skill with a one-line ASD-STE100 instruction, not only with no instruction.

### Step 8: commit and pull request text

Dependency: step 5. This step is last because the parse of `git commit` arguments is fragile.

## 7. Uncertainty and open questions

What this report did not verify:

- The latency of PR 132. All timings are from `main`.
- The cause of the code-span miss in `one-instruction-per-sentence`.
- The `MessageDisplay` hold-back option.
- Hook behaviour in a live Claude Code session. The hook facts come from the reference only.
- A built `dist/` in a plugin install. The hook needs the engine, and `dist/` is not committed.

Other false blocks that this report found in its own drafts:

- `number-unit-format` reads the date `2026-12-09` as a number and a unit.
- `number-unit-format` reads `1,100` as a decimal comma.
- The comma count includes commas between code spans. A list of five identifiers in backticks fails.
- The step limit applies to every numbered list, including a list of descriptions. This report uses headings in place of a numbered plan for that reason.

Decided by the user: the default mode is "correct now", and a second reply on the screen is acceptable. The hook does not check subagent reports.

Questions for the user:

- Must the existing `ste-ai-prose-style` skill merge into the companion skill?
