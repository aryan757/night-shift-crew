/**
 * The allow-list enforcement for Tirion's diff (docs/PLAN.md FIX 3): Tirion may change only
 * `vision/train/**`, `vision/augment/**`, and `configs/experiments/**`. This runs on the changed
 * path list from `git diff --name-only main...exp/<id>`, before the Reviewer agent is even asked
 * and before any training starts, so a disallowed path costs nothing.
 */

import { execFileSync } from "node:child_process";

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
  const output = execFileSync("git", ["diff", "--name-only", `${baseRef}...${headRef}`], {
    cwd: repoDir,
    encoding: "utf8"
  });
  return output.split("\n").map((line) => line.trim()).filter((line) => line.length > 0);
};

/** Runs the full diff guard: gets the changed paths between `baseRef` and `headRef` in `repoDir`
 * (via `gitDiffNameOnly`, defaulting to the real `git diff --name-only`), then checks them against
 * the allow-list. */
export function runDiffGuard(
  repoDir: string,
  baseRef: string,
  headRef: string,
  gitDiffNameOnly: GitDiffNameOnlyFn = runGitDiffNameOnly
): DiffGuardResult {
  const changedPaths = gitDiffNameOnly(repoDir, baseRef, headRef);
  return checkPathsAgainstAllowList(changedPaths);
}
