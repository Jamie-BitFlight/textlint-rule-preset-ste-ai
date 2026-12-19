#!/usr/bin/env bash
#
# Pin the Husky recipe that README.md and docs/pre-commit-hooks.md document: one command,
# `npx --yes textlint-rule-preset-ste-ai lint --staged --fail-on-review`. This script checks that both
# docs show that command, then runs it in a scratch git repository. It confirms that the command lints
# what `git commit` would record -- the staged blob -- under the configuration a bare `ste-ai lint`
# sees from the repository root, and that it keeps the CLI's exit codes (AGENTS.md, "A doc that
# describes runtime behaviour needs an executable pin").
#
# `npx --yes textlint-rule-preset-ste-ai` is replaced by a stub on PATH that runs this repository's
# own build. See check-pre-commit-hook-manifest.sh for why the self-link cannot serve.
#
# Usage: scripts/ci/check-husky-recipe.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

hook_command='npx --yes textlint-rule-preset-ste-ai lint --staged --fail-on-review'

for doc in README.md docs/pre-commit-hooks.md; do
  grep -qF -- "$hook_command" "$doc" || {
    echo "$doc does not show the Husky command: $hook_command" >&2
    exit 1
  }
done

if [ ! -f dist/cli/main.js ]; then
  echo "dist/cli/main.js is missing. Run 'vp pack' first." >&2
  exit 2
fi

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

mkdir "$scratch/bin"
cat > "$scratch/bin/npx" <<STUB
#!/bin/sh
[ "\$1" = "--yes" ] && shift
[ "\$1" = "textlint-rule-preset-ste-ai" ] && shift
exec node "$repo_root/dist/cli/main.js" "\$@"
STUB
chmod +x "$scratch/bin/npx"
export PATH="$scratch/bin:$PATH"

work="$scratch/work"
mkdir "$work"
cd "$work"
git init -q .
git config user.email "ci@example.invalid"
git config user.name "ci"
printf 'Seed.\n' > 'my doc.md'
git add .
git commit -q -m seed

fail() {
  echo "Husky recipe: $1" >&2
  echo "--- output ---" >&2
  cat "$scratch/out" >&2
  exit 1
}

run_hook() {
  set +e
  # Husky 9 runs each hook with `sh -e`, so the pin does too.
  sh -ec "$hook_command" > "$scratch/out" 2>&1
  hook_status=$?
  set -e
}

# Start each case from a clean index and working tree, at the last commit.
reset_tree() {
  git reset -q --hard
  git clean -qfdx
}

# Staged clean, unstaged violation on top: the commit is clean, so the hook must pass.
printf 'Use the tool.\n' > 'my doc.md'
git add 'my doc.md'
printf 'Utilise the the tool.\n' > 'my doc.md'
run_hook
[ "$hook_status" -eq 0 ] || fail "blocked a clean staged file because of an unstaged edit (exit $hook_status)."

# Staged violation, unstaged clean edit on top: the commit carries the violation, so the hook must
# exit 1, the CLI's own code for a finding.
printf 'Utilise the the tool.\n' > 'my doc.md'
git add 'my doc.md'
printf 'Use the tool.\n' > 'my doc.md'
run_hook
[ "$hook_status" -eq 1 ] || fail "did not exit 1 for a staged violation under a clean working tree (exit $hook_status)."
grep -q "unapproved-vocabulary" "$scratch/out" || fail "did not report the staged violation."
grep -q "my doc.md" "$scratch/out" || fail "did not name the staged file in its diagnostics."

# A staged file that is gone from the working tree is still linted from the index.
reset_tree
printf 'Utilise the tool.\n' > gone.md
git add gone.md
rm gone.md
run_hook
[ "$hook_status" -eq 1 ] || fail "did not lint a staged file that is missing from the working tree (exit $hook_status)."

# A tracked name that starts with a hyphen is still linted, not read as an option.
reset_tree
printf 'Utilise the the tool.\n' > ./--notes.md
git add -- ./--notes.md
run_hook
[ "$hook_status" -eq 1 ] || fail "skipped a file whose name starts with a hyphen (exit $hook_status)."

# Nothing staged that the hook covers: exit 0.
reset_tree
printf 'int x;\n' > code.c
git add code.c
run_hook
[ "$hook_status" -eq 0 ] || fail "failed with no staged prose (exit $hook_status)."

# A staged Markdown symlink: its blob is the link target, not prose. The hook must name it on
# stderr instead of passing in silence, and must still lint a regular file staged beside it.
reset_tree
printf 'Utilise the the tool.\n' > target.txt
git add target.txt
git commit -q -m target
ln -s target.txt link.md
git add link.md
run_hook
[ "$hook_status" -eq 0 ] || fail "failed on a staged symlink alone (exit $hook_status)."
grep -q "Not linted, a symlink: link.md" "$scratch/out" || fail "skipped a staged symlink without naming it."
printf 'Utilise the tool.\n' > beside.md
git add beside.md
run_hook
[ "$hook_status" -eq 1 ] || fail "did not lint a regular file staged beside a symlink (exit $hook_status)."
grep -q "beside.md" "$scratch/out" || fail "did not name the regular file staged beside a symlink."

# The configuration a bare `ste-ai lint` finds from the repository root must apply unchanged. That
# includes the `.jsonc` file name, a `rulePack` path relative to the root, and `overrides` globs
# matched against the repository-relative path, in both directions.
reset_tree
mkdir -p packs
cp "$repo_root/examples/rule-pack/acme-pack.json" packs/acme-pack.json
cat > .ste-ai.jsonc <<'JSONC'
{
  // A comment, so only the .jsonc reader accepts this file.
  "rulePack": "packs/acme-pack.json",
  "overrides": [
    { "files": ["docs/off/**"], "rules": { "unapproved-vocabulary": { "enabled": false } } },
    { "files": ["docs/on/**"], "rules": { "abbreviation-introduction": { "enabled": true } } }
  ]
}
JSONC
git add .ste-ai.jsonc packs/acme-pack.json
git commit -q -m config

# The relative `rulePack` path loads the pack: "Actuate" is unapproved only in the Acme pack.
printf 'Actuate the valve.\n' > pack.md
git add pack.md
run_hook
[ "$hook_status" -eq 1 ] || fail "did not load the rule pack that .ste-ai.jsonc names by a relative path (exit $hook_status)."
grep -q 'Use "open"' "$scratch/out" || fail "did not report the rule pack's own finding."

# An override that turns a rule off: the staged violation must pass.
reset_tree
mkdir -p docs/off
printf 'Actuate the valve.\n' > docs/off/a.md
git add docs/off/a.md
run_hook
[ "$hook_status" -eq 0 ] || fail "ignored an override that turns a rule off (exit $hook_status)."

# An override that turns a rule on: the staged finding must block, under its repository path.
reset_tree
mkdir -p docs/on
printf 'Check the XQZ unit.\n' > docs/on/a.md
git add docs/on/a.md
run_hook
[ "$hook_status" -eq 1 ] || fail "ignored an override that turns a rule on (exit $hook_status)."
grep -q "abbreviation-introduction" "$scratch/out" || fail "did not report the rule that the override turns on."
grep -q "docs/on/a.md" "$scratch/out" || fail "did not name the staged file by its repository path."

# A relative, extensionless `STE_AI_CONFIG` file wins over `.ste-ai.jsonc`, as it does for a bare
# `ste-ai lint`. It turns `unapproved-vocabulary` off, so the staged file passes.
reset_tree
printf '{ "rules": { "unapproved-vocabulary": { "enabled": false } } }\n' > .ste-ai-config
git add .ste-ai-config
git commit -q -m explicit-config
printf 'Actuate the valve.\n' > explicit.md
git add explicit.md
STE_AI_CONFIG=.ste-ai-config run_hook
[ "$hook_status" -eq 0 ] || fail "ignored a relative, extensionless STE_AI_CONFIG (exit $hook_status)."
run_hook
[ "$hook_status" -eq 1 ] || fail "passed the same file without STE_AI_CONFIG, so the case above proves nothing (exit $hook_status)."

# Exit 2: a configuration file the CLI rejects is a usage error, and the hook keeps the code.
reset_tree
printf '{ "bogus": 1 }\n' > bad-config.json
printf 'Use the tool.\n' > clean.md
git add clean.md
STE_AI_CONFIG=bad-config.json run_hook
[ "$hook_status" -eq 2 ] || fail "did not keep exit 2 for a rejected configuration (exit $hook_status)."

# Exit 3: an `error`-level run notice on an otherwise clean file, here a rule skipped for invalid
# options.
printf '{ "rules": { "abbreviation-introduction": { "enabled": true, "minLength": 8, "maxLength": 3 } } }\n' > bad-options.json
STE_AI_CONFIG=bad-options.json run_hook
[ "$hook_status" -eq 3 ] || fail "did not keep exit 3 for an error-level run notice (exit $hook_status)."

# Exit 1 with `--fail-on-review`: a review-required finding alone blocks the commit.
printf 'The valve is opened by the operator.\n' > clean.md
git add clean.md
run_hook
if grep -q "0 error(s), 0 review-required" "$scratch/out"; then
  fail "the review-required case found nothing, so it proves nothing."
fi
[ "$hook_status" -eq 1 ] || fail "did not exit 1 for a review-required finding under --fail-on-review (exit $hook_status)."

echo "Husky recipe lints the staged blob, with the root configuration, and keeps the CLI exit codes."
