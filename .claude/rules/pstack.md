# pstack in this repository

The pstack skills in `.claude/skills/` and the two pstack agents in `.claude/agents/` use Cursor names. Use the mappings in this file when a pstack skill or agent tells you to do something.

## Tools and agents

| Cursor name | Claude Code equivalent |
| --- | --- |
| `Task` | `Agent` |
| `AskQuestion` | `AskUserQuestion` |
| `subagent_type: generalPurpose` | `subagent_type: "general-purpose"` |
| `readonly: true` | `subagent_type: "Explore"`. Tell the agent not to edit files. Run `git status` after it finishes. |
| `readonly: false` | `subagent_type: "general-purpose"` |
| `environment: "cloud"` | `isolation: "worktree"`. Name the commit that the agent must check out. |
| `environment: "local"` | Omit the field. |
| `run_in_background: true` | Omit the field. Agents run in the background by default. |
| `resume` | Send the earlier agent a message with `SendMessage`. The agent continues with its context and its worktree. Do not start a new agent to replace an agent that made progress. |
| `file_attachments` | Put the paths in the brief. |
| `scripts/watch-pr/watch-pr` (the `babysit` and `shipping` playbooks) | Do not run it. It calls `gh pr` and the GitHub GraphQL API, and a Claude Code cloud session refuses both. Call `subscribe_pr_activity` for the pull request. Read its state with the `gh api repos/...` routes. |
| An instruction to run another pstack skill | Read `.claude/skills/<name>/SKILL.md` and do its steps. |

## Models

The `model` field accepts only `haiku`, `sonnet`, `opus` and `fable`. The `effort` field sets the reasoning level.

- A Cursor model name such as `claude-opus-5-5-high-fast` becomes `model: "opus"` and `effort: "high"`.
- A `gemini-*` name or another model name that is not a Claude model becomes `model: "opus"`, with the effort of that role. Always set `model` on every agent that you start.
- The two pstack agents name a Cursor model in their `model:` line. Always set `model` and `effort` when you start one of them.
- Ask the user before you add `fable` to a panel. `AGENTS.md` has this rule.

## Model for each role

This list replaces `~/.cursor/rules/pstack-models.mdc`. Do not read or write that file. To change a role, edit this list.

| Role | Model and effort |
| --- | --- |
| feature, refactoring | `opus`, `high` |
| bug-fix | `opus`, `high` |
| perf-issue | `opus`, `high` |
| hillclimb | `opus`, `high` |
| judgment and prose | `opus`, `high` |
| arena runners | `opus` with `medium`, and `sonnet` with `high` |
| arena cross-judge pool | None. No model from a different vendor is available. |
| swarm workers | `sonnet`, `medium` |
| interrogate reviewers | `opus` with `medium`, and `sonnet` with `high` |
