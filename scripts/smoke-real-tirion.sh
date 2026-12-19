#!/bin/bash
#
# MANUAL SMOKE TEST ONLY -- never run by `npm test`, never run in CI.
#
# Runs the REAL `tirion` CLI once, against a disposable throwaway git repo,
# on a throwaway branch, to confirm that Tirion's login/credential lookup and
# file access behave the same way through a `tirion worktree add` worktree as
# they do on a bare `tirion --prompt` call (see docs/PLAN.md Milestone 7).
# This makes a real network call to whatever model `tirion` is configured
# with, and bills whatever provider that is. It is run by hand, when a human
# chooses to, not automatically.
#
# Usage:
#   bash scripts/smoke-real-tirion.sh
#
# What it does:
#   1. Creates a brand-new, empty git repo under $TMPDIR (never inside this
#      project's own checkout).
#   2. Commits one trivial Python file on its main branch.
#   3. Opens a `tirion worktree add` worktree on branch exp/smoke-test.
#   4. Runs one real, cheap `tirion --prompt` inside that worktree, asking it
#      to make one trivial one-line edit.
#   5. Prints the diff it produced, and removes the worktree.
#
# This script intentionally does NOT touch vision/ or this project's own
# training code: it proves the worktree/login/file-access mechanics work,
# not that a real experiment runs correctly (Milestone 4-6 already cover
# that with fakes).

set -euo pipefail

if ! command -v tirion >/dev/null 2>&1; then
  echo "tirion is not on PATH; install it before running this smoke test." >&2
  exit 1
fi

SCRATCH_DIR="$(mktemp -d "${TMPDIR:-/tmp}/nsv-smoke-tirion.XXXXXX")"
echo "Scratch repo: $SCRATCH_DIR"
trap 'rm -rf "$SCRATCH_DIR"' EXIT

cd "$SCRATCH_DIR"
git init -q
git config user.email "smoke-test@example.invalid"
git config user.name "Night Shift Smoke Test"
cat > greeting.py <<'EOF'
def greet(name: str) -> str:
    return f"Hello, {name}!"
EOF
git add greeting.py
git commit -qm "initial commit"
git branch -M main

echo "--- tirion worktree add ---"
WORKTREE_JSON="$(tirion worktree add smoke-test --from main --branch exp/smoke-test --json)"
echo "$WORKTREE_JSON"
WORKTREE_PATH="$(node -e '
  const data = JSON.parse(process.argv[1]);
  const find = (value) => {
    if (value === null || typeof value !== "object") return undefined;
    if (!Array.isArray(value) && value.slug === "smoke-test" && typeof value.path === "string") return value.path;
    const children = Array.isArray(value) ? value : Object.values(value);
    for (const child of children) {
      const found = find(child);
      if (found) return found;
    }
    return undefined;
  };
  const path = find(data);
  if (!path) { console.error("could not find worktree path in JSON"); process.exit(1); }
  console.log(path);
' "$WORKTREE_JSON")"
echo "Worktree path: $WORKTREE_PATH"

PROMPT_FILE="$SCRATCH_DIR/prompt.txt"
cat > "$PROMPT_FILE" <<'EOF'
Add a single-line docstring to the greet function in greeting.py, saying
what it does. Make no other change. Commit it when done.
EOF

echo "--- tirion --prompt (real call, bills your configured provider) ---"
tirion -C "$WORKTREE_PATH" --prompt "@$PROMPT_FILE" --format result-json \
  --prompt-permission-mode fail-on-ask --timeout 120 --max-model-requests 10

echo "--- diff produced ---"
(cd "$WORKTREE_PATH" && git --no-pager diff main...exp/smoke-test)

echo "--- tirion worktree remove ---"
tirion worktree remove smoke-test --json || echo "worktree remove reported a problem; cleaning up the scratch dir regardless"

echo "Smoke test finished."
