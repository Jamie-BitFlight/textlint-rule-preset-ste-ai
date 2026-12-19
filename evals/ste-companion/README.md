# Companion skill evaluation

This evaluation asks one question. Does the skill make more chat replies pass the chat hook than a one-line instruction does? The method follows the evaluation in the caveman skill repository (`JuliusBrussee/caveman`, `evals/README.md`). That evaluation compares the skill with a plain instruction, not with no instruction.

## Arms

| Arm | Added system prompt text |
| --- | --- |
| `baseline` | None. |
| `instruction` | `All output to the user should be thought through step by step and written to ASD-STE100 standards.` |
| `skill` | The instruction, then `.claude/skills/ste-ai-companion/SKILL.md` and its word list. |

The honest comparison is `skill` against `instruction`. The `skill` arm gets the skill text directly. So this evaluation does not test whether Claude Code loads the skill by itself. The `skill` arm has no tools, so it cannot open `references/word-list.md`. The runner appends that file to the skill text.

Each call runs `claude -p` in an empty temporary directory. The flags turn off user settings, Model Context Protocol (MCP) servers, skills and tools. So no `CLAUDE.md`, plugin or hook reaches any arm.

## Cases

`prompts.json` holds chat replies that a coding agent writes to a user. Each prompt gives all the facts, so the reply needs no tools. `mustInclude` lists regular expressions for facts that the reply must keep. Letter case does not matter for these. `mustIncludeCaseSensitive` lists expressions that must match with letter case, for example `branch -d` and not `branch -D`.

## Scores

`score.ts` runs each reply through this repository's deterministic analysis with the default configuration. It does not call a model. For each arm, it gives:

- The share of replies with no `error` finding. This is the share that passes the chat hook on the first reply.
- Errors per 100 words.
- The share of replies that keep every fact in `mustInclude`.
- Mean words, median output tokens (thinking included), median input tokens and the total cost.
- The errors for each rule.

Set `STE_EVAL_RULES_OFF` to a comma-separated list of rule ids to score as if those rules were off.

## Run

```sh
STE_EVAL_MODEL=sonnet STE_EVAL_REPEATS=2 node evals/ste-companion/run.mjs
npx tsx evals/ste-companion/score.ts evals/ste-companion/snapshots/sonnet.json
```

`run.mjs` calls the model once for each case, arm and repeat. It saves the snapshot after each call. A scoring change needs no new calls: run `score.ts` on the committed snapshot again.
