/**
 * The allow-list enforcement for Tirion's diff (docs/PLAN.md FIX 3): Tirion may change only
 * `vision/train/**`, `vision/augment/**`, and `configs/experiments/**`. This runs on the changed
 * path list from `git diff --name-only main...exp/<id>`, before the Reviewer agent is even asked
 * and before any training starts, so a disallowed path costs nothing.
 *
 * Two things must happen before the diff is trustworthy, both handled here:
 *
 * - Renames: `git diff --name-only` by default reports only a rename's NEW path, so
 *   `git mv vision/eval/evaluate.py vision/train/evaluate.py` would show only
 *   `vision/train/evaluate.py` and pass the guard, even though the OLD path (protected code) was
 *   also touched. `runGitDiffNameOnly` always passes `--no-renames`, so both the old and the new
 *   path of a rename are reported and checked.
 * - Uncommitted work: `git diff` only ever sees committed history, but training runs from the
 *   worktree's actual files on disk, committed or not. `commitAllWorktreeChanges` must run BEFORE
 *   `runDiffGuard`: it stages everything in the worktree, including untracked files (`git add -A`),
 *   commits it, and then verifies `git status --porcelain` is empty -- so every file Tirion touched
 *   or created, tracked or not, is part of the commit history the diff guard actually inspects.
 */

import { execFileSync } from "node:child_process";

import { getGitBin } from "../config/bins.js";

/** The only path prefixes Tirion's diff may touch. Each is a directory prefix match: a path is
 * allowed when it equals the prefix or starts with `${prefix}/`. */
export const ALLOWED_PATH_PREFIXES: readonly string[] = Object.freeze([
  "vision/train",
  "vision/augment",
  "configs/experiments"
]);

export function isPathAllowed(path: string): boolean {
  return ALLOWED_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

export interface DiffGuardResult {
  readonly ok: boolean;
  readonly changedPaths: readonly string[];
  readonly violatingPaths: readonly string[];
}

/** Checks every path in `changedPaths` against the allow-list. `ok` is true only when every path
 * is allowed; an empty diff (`changedPaths` is empty) is `ok: true` -- Tirion changing nothing is
 * not itself a violation (though it is likely a loss the caller should still treat as one, by its
 * own rules, not this guard's). */
export function checkPathsAgainstAllowList(changedPaths: readonly string[]): DiffGuardResult {
  const violatingPaths = changedPaths.filter((path) => !isPathAllowed(path));
  return { ok: violatingPaths.length === 0, changedPaths, violatingPaths };
}

export type GitDiffNameOnlyFn = (repoDir: string, baseRef: string, headRef: string) => string[];

/** Runs `git diff --name-only <baseRef>...<headRef>` in `repoDir` and returns the changed paths,
 * one per line, blank lines dropped. The real implementation `execFileSync`s `git` directly; every
 * test passes a fake instead, so no test here needs a real git repository with two real branches. */
export const runGitDiffNameOnly: GitDiffNameOnlyFn = (repoDir, baseRef, headRef) => {
  // --no-renames: a rename must show both its old and new path, never collapse to just the new
  // one (see this module's docstring). getGitBin() resolves an absolute, validated path, so the
  // OS's PATH lookup is never consulted at the point of the call (SonarQube typescript:S4036).
  const output = execFileSync(
    getGitBin(),
    ["diff", "--no-renames", "--name-only", `${baseRef}...${headRef}`],
    { cwd: repoDir, encoding: "utf8" }
  );
  return output.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
};

/** Runs the full diff guard: gets the changed paths between `baseRef` and `headRef` in `repoDir`
 * (via `gitDiffNameOnly`, defaulting to the real, `--no-renames` `git diff --name-only`), then
 * checks them against the allow-list. Call `commitAllWorktreeChanges` on `repoDir` first, so
 * `headRef`'s committed history actually includes every file Tirion touched (see this module's
 * docstring); this function itself does not commit anything. */
export function runDiffGuard(
  repoDir: string,
  baseRef: string,
  headRef: string,
  gitDiffNameOnly: GitDiffNameOnlyFn = runGitDiffNameOnly
): DiffGuardResult {
  const changedPaths = gitDiffNameOnly(repoDir, baseRef, headRef);
  return checkPathsAgainstAllowList(changedPaths);
}

export interface CommitWorktreeChangesResult {
  /** Whether anything was staged (and so committed) at all. `false` when the worktree was already
   * clean -- not itself a failure. */
  readonly committed: boolean;
  /** Whether `git status --porcelain` was empty after the add+commit. `false` means some change
   * could not be captured by the commit (a real problem: see this module's docstring), and the
   * caller should fail the attempt rather than run the diff guard against an incomplete history. */
  readonly clean: boolean;
  /** `git status --porcelain`'s own output after the add+commit, for a failure message; empty
   * when `clean` is `true`. */
  readonly remainingStatus: string;
}

export type RunGitFn = (repoDir: string, args: readonly string[]) => string;

/** Runs `git` with `args` in `repoDir` and returns its stdout. The real implementation
 * `execFileSync`s `git` at its resolved, absolute path (`config/bins.ts`); tests pass a fake
 * instead. */
export const runGit: RunGitFn = (repoDir, args) =>
  execFileSync(getGitBin(), [...args], { cwd: repoDir, encoding: "utf8" });

/** Stages every change in `repoDir`'s worktree, tracked or not (`git add -A`), commits it if
 * anything was staged, and confirms the worktree is clean afterward (`git status --porcelain`
 * empty). Must run before `runDiffGuard` so the diff it checks actually includes every file Tirion
 * touched, including a brand-new untracked file -- `git diff` never sees an uncommitted change at
 * all, so without this step such a file would be invisible to the guard, not merely unchecked. */
export function commitAllWorktreeChanges(
  repoDir: string,
  message: string,
  runGitFn: RunGitFn = runGit
): CommitWorktreeChangesResult {
  const beforeStatus = runGitFn(repoDir, ["status", "--porcelain"]);
  const hadChanges = beforeStatus.trim().length > 0;

  if (hadChanges) {
    runGitFn(repoDir, ["add", "-A"]);
    runGitFn(repoDir, ["commit", "-m", message]);
  }

  const remainingStatus = runGitFn(repoDir, ["status", "--porcelain"]);
  return { committed: hadChanges, clean: remainingStatus.trim().length === 0, remainingStatus };
}
