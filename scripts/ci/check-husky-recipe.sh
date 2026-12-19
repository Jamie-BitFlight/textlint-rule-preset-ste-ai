#!/usr/bin/env bash
#
# Run the Husky recipe that docs/pre-commit-hooks.md documents, in a scratch git repository, and
# confirm it lints what `git commit` would record -- the staged blob -- not the working-tree file.
#
# The recipe is extracted from the documentation, not copied here, so editing the documented
# snippet changes what this script runs. That is the point: the prose claims "lints the staged
# content", and this script is the executable pin for that claim (AGENTS.md, "A doc that describes
# runtime behaviour needs an executable pin").
#
# For most cases, `npx --yes textlint-rule-preset-ste-ai` is replaced by a stub on PATH that runs
# this repository's own build. See check-pre-commit-hook-manifest.sh for why the self-link cannot
# serve. The last case runs the real `npx` against a consumer-shaped `node_modules`, offline, to pin
# that the recipe still finds the local install after it moves into its scratch directory.
#
# Usage: scripts/ci/check-husky-recipe.sh
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$repo_root"

doc="docs/pre-commit-hooks.md"

if [ ! -f dist/cli/main.js ]; then
  echo "dist/cli/main.js is missing. Run 'vp pack' first." >&2
  exit 2
fi

scratch="$(mktemp -d)"
trap 'rm -rf "$scratch"' EXIT

# The first fenced `sh` block whose first line is `# .husky/pre-commit`.
awk '
  /^```sh$/ { fence = 1; first = 1; next }
  /^```$/   { if (found) exit; fence = 0; next }
  fence && first { first = 0; if ($0 == "# .husky/pre-commit") found = 1; if (found) next }
  fence && found { print }
' "$doc" > "$scratch/hook.sh"

if [ ! -s "$scratch/hook.sh" ]; then
  echo "$doc: no '# .husky/pre-commit' sh block found." >&2
  exit 1
fi

mkdir "$scratch/bin"
cat > "$scratch/bin/npx" <<STUB
#!/bin/sh
[ "\$1" = "--yes" ] && shift
[ "\$1" = "textlint-rule-preset-ste-ai" ] && shift
exec node "$repo_root/dist/cli/main.js" "\$@"
STUB
chmod +x "$scratch/bin/npx"
real_path="$PATH"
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
  echo "$doc: Husky recipe $1" >&2
  exit 1
}

run_hook() {
  set +e
  # Husky 9 runs each hook with `sh -e`, so the pin does too.
  sh -e "$scratch/hook.sh" > "$scratch/out" 2>&1
  hook_status=$?
  set -e
}

# Staged clean, unstaged violation on top: the commit is clean, so the hook must pass.
printf 'Use the tool.\n' > 'my doc.md'
git add 'my doc.md'
printf 'Utilise the the tool.\n' > 'my doc.md'
run_hook
[ "$hook_status" -eq 0 ] || fail "blocked a clean staged file because of an unstaged edit (exit $hook_status)."

# Staged violation, unstaged clean edit on top: the commit carries the violation, so the hook must block.
printf 'Utilise the the tool.\n' > 'my doc.md'
git add 'my doc.md'
printf 'Use the tool.\n' > 'my doc.md'
run_hook
[ "$hook_status" -ne 0 ] || fail "passed a staged violation because the working tree looked clean."
grep -q "unapproved-vocabulary" "$scratch/out" || fail "did not report the staged violation."
grep -q "my doc.md" "$scratch/out" || fail "did not name the staged file in its diagnostics."

# A tracked name that starts with a hyphen must still be linted, not read as an option.
git reset -q
git checkout -q -- 'my doc.md'
printf 'Utilise the the tool.\n' > ./--notes.md
git add -- ./--notes.md
run_hook
[ "$hook_status" -ne 0 ] || fail "skipped a file whose name starts with a hyphen."

# Nothing staged that the hook covers: exit 0 without running the linter.
git reset -q
rm -f -- ./--notes.md
printf 'int x;\n' > code.c
git add code.c
run_hook
[ "$hook_status" -eq 0 ] || fail "failed with no staged prose (exit $hook_status)."

# A staged Markdown symlink: its blob is the link target, not prose. The hook must name it on
# stderr instead of passing in silence, and must still lint a regular file staged beside it.
git reset -q
rm -f code.c
printf 'Utilise the the tool.\n' > target.txt
git add target.txt
git commit -q -m target
ln -s target.txt link.md
git add link.md
run_hook
[ "$hook_status" -eq 0 ] || fail "failed on a staged symlink alone (exit $hook_status)."
grep -q "link.md" "$scratch/out" || fail "skipped a staged symlink without naming it."
printf 'Utilise the tool.\n' > beside.md
git add beside.md
run_hook
[ "$hook_status" -ne 0 ] || fail "did not lint a regular file staged beside a symlink."
grep -q "beside.md" "$scratch/out" || fail "did not name the regular file staged beside a symlink."
git reset -q
rm -f link.md beside.md

# The configuration a bare `ste-ai lint` finds from the repository root must apply unchanged. That
# includes the `.jsonc` file name, a `rulePack` path relative to the root, and `overrides` globs
# matched against the repository-relative path, in both directions.
git reset -q
rm -f code.c
mkdir -p packs docs/off docs/on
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
[ "$hook_status" -ne 0 ] || fail "did not load the rule pack that .ste-ai.jsonc names by a relative path."
grep -q 'Use "open"' "$scratch/out" || fail "did not report the rule pack's own finding."

# An override that turns a rule off: the staged violation must pass.
git reset -q
rm -f pack.md
printf 'Actuate the valve.\n' > docs/off/a.md
git add docs/off/a.md
run_hook
[ "$hook_status" -eq 0 ] || fail "ignored an override that turns a rule off (exit $hook_status)."

# An override that turns a rule on: the staged finding must block, under its repository path.
git reset -q
rm -rf docs/off
printf 'Check the XQZ unit.\n' > docs/on/a.md
git add docs/on/a.md
run_hook
[ "$hook_status" -ne 0 ] || fail "ignored an override that turns a rule on."
grep -q "abbreviation-introduction" "$scratch/out" || fail "did not report the rule that the override turns on."
grep -q "docs/on/a.md" "$scratch/out" || fail "did not name the staged file by its repository path."

# The real `npx`, offline, must find the local install the way a consumer has it: a devDependency
# in `node_modules`, with its `ste-ai` bin link. The recipe runs from its scratch directory, so this
# fails if the recipe does not make that install reachable from there.
printf '{ "private": true, "devDependencies": { "textlint-rule-preset-ste-ai": "*" } }\n' > package.json
printf 'node_modules\n' > .gitignore
git add package.json .gitignore
mkdir -p node_modules/.bin
ln -s "$repo_root" node_modules/textlint-rule-preset-ste-ai
ln -s ../textlint-rule-preset-ste-ai/dist/cli/main.js node_modules/.bin/ste-ai
PATH="$real_path" npm_config_offline=true run_hook
[ "$hook_status" -ne 0 ] || fail "passed a staged finding when it ran through the real npx."
grep -q "abbreviation-introduction" "$scratch/out" || fail "did not reach the local install through the real npx, offline."

echo "Husky recipe lints the staged blob, in both partial-staging directions, with the root configuration."
