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
# `npx --yes textlint-rule-preset-ste-ai` is replaced by a stub on PATH that runs this
# repository's own build. See check-pre-commit-hook-manifest.sh for why the self-link cannot serve.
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

echo "Husky recipe lints the staged blob, in both partial-staging directions."
