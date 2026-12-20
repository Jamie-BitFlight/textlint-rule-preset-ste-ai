# Issue tracker: GitHub

The issues and the specifications for this repository are GitHub issues. Use the `gh` command-line interface (CLI) for all operations.

## Conventions

- To create an issue, run `gh issue create --title "..." --body "..."`. Use a heredoc for a body with more than one line.
- To read an issue, run `gh issue view <number> --json number,title,body,labels,comments`.
- To list issues, run `gh issue list --state open --json number,title,body,labels,comments`. Add `--label` and `--state` filters as necessary.
- To make an issue a sub-issue of a parent, run `gh issue create --parent <parent> ...`. You can also run `gh issue edit <parent> --add-sub-issue <child>` later.
- To record that one issue blocks another, run `gh issue edit <child> --add-blocked-by <blocker>`. This uses the native issue dependencies of GitHub.
- To comment on an issue, run `gh issue comment <number> --body "..."`.
- To apply a label, run `gh issue edit <number> --add-label "..."`. To remove a label, use `--remove-label "..."` in place of `--add-label`.
- To close an issue, post the reason with `gh issue comment` first. Then run `gh issue close <number>`.

Sub-issues and issue dependencies need `gh` version 2.94 or later. An older `gh` can use the routes `issues/<parent>/sub_issues` and `issues/<child>/dependencies/blocked_by` through `gh api`. These routes take the database ID of the issue. Get that ID with `gh api repos/<owner>/<repo>/issues/<n> --jq .id`. Do not use the issue number or the `node_id`.

An issue is ready to start when all of its blockers are closed. To count the open blockers, run `gh api repos/<owner>/<repo>/issues/<n> --jq .issue_dependencies_summary.blocked_by`.

The `gh` CLI gets the repository from `git remote -v`. File issues only in `Jamie-BitFlight/textlint-rule-preset-ste-ai`. Never file an issue in `mattpocock/skills`.

## In a Claude Code cloud session

A Claude Code cloud session refuses `gh issue` and `gh pr`. Use the GitHub routes with `gh api` in place of these commands. For example, send a `POST` to `repos/<owner>/<repo>/issues` to create an issue.

## Pull requests as a triage surface

**Pull requests as a request surface: no.** _The `/triage` skill reads this flag. Set it to `yes` when this repository treats an external pull request as a feature request._

When the flag is `yes`, pull requests use the same labels and states as issues. Use the `gh pr` commands in place of the `gh issue` commands. GitHub uses one number series for issues and pull requests. So `#42` can be an issue or a pull request. Try `gh pr view 42` first. If that fails, use `gh issue view 42`.

## When a skill says "publish to the issue tracker"

Create a GitHub issue.

## When a skill says "fetch the relevant ticket"

Read the issue, as the conventions above show.

## Wayfinding operations

The `/wayfinder` skill uses these operations. The map is one issue. Its child issues are the tickets.

- The map is an issue with the label `wayfinder:map`. Its body has a Notes section, a "Decisions so far" section and a Fog section.
- A child ticket is a sub-issue of the map. Its label is `wayfinder:research`, `wayfinder:prototype`, `wayfinder:grilling` or `wayfinder:task`.
- The next ticket is the first open sub-issue of the map that has no assignee and no open blocker. Get the sub-issues with `gh api repos/{owner}/{repo}/issues/<map>/sub_issues`.
- To claim a ticket, run `gh issue edit <n> --add-assignee @me` before any other write.
- To resolve a ticket, comment the answer and close the ticket. Then add a link and a short summary under the "Decisions so far" heading of the map.
