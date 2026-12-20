# pstack in this repository

The pstack plugin supplies the pstack skills and the two pstack agents. The file `docs/harness/claude-code.md` in the plugin maps the Cursor names in the skills to Claude Code. Read that file once in each session, before you use a pstack skill.

## Changes for a cloud session

A Claude Code cloud session refuses `gh pr` and the GitHub GraphQL API. Use these replacements:

- Do not run `scripts/watch-pr/watch-pr` from the `babysit` and `shipping` playbooks. Call `subscribe_pr_activity` for the pull request.
- Read the state of a pull request with the `gh api repos/...` routes.
- When a step tells you to run `gh pr create`, send a `POST` to `repos/{owner}/{repo}/pulls` with `gh api`.

## Model for each role

The `setup-pstack` skill writes its role lines to `~/.claude/rules/pstack-models.md`. A fresh cloud container does not keep that file. So the role lines for this repository are in this file. Do not run `setup-pstack` to write the file in your home directory. To change a role, edit the block below.

Ask the user before you add `fable` to a panel. `AGENTS.md` has this rule.

```text
# defaults: 3
# budget: large (xhigh)
feature, refactoring: opus xhigh
bug-fix: opus xhigh
perf-issue: opus xhigh
hillclimb: opus xhigh
judgment and prose: opus xhigh
arena runners: opus high, sonnet high, inherit-parent
arena cross-judge pool: opus high, inherit-parent
swarm workers: opus high
interrogate reviewers: opus high, sonnet high, inherit-parent
```

The arena judge must come from a vendor that is different from the parent session. This session can use only Claude models, and an `inherit-parent` entry never judges. So no entry in the cross-judge pool can judge, and the arena runs without a cross-judge.
