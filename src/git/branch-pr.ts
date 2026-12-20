/**
 * Pushes an experiment's branch and opens or reuses exactly one PR into `main` per experiment id
 * (docs/PLAN.md Milestone 8), via `git push` and `gh pr create`/`gh pr list --head`. Every function
 * takes injectable runner functions (`GitRunFn`/`GhRunFn`), defaulting to real `execFileSync` calls;
 * every test passes fakes, so no test here makes a real push or opens a real PR.
 */

import { execFileSync } from "node:child_process";

import { getGhBin, getGitBin } from "../config/bins.js";

export type GitRunFn = (repoDir: string, args: readonly string[]) => string;
export type GhRunFn = (repoDir: string, args: readonly string[]) => string;

// Resolved to an absolute, validated path (see config/bins.ts) before being passed to
// execFileSync, so the OS's PATH lookup is never consulted at the point of the call
// (SonarQube typescript:S4036).
export const runGit: GitRunFn = (repoDir, args) =>
  execFileSync(getGitBin(), [...args], { cwd: repoDir, encoding: "utf8" });

export const runGh: GhRunFn = (repoDir, args) =>
  execFileSync(getGhBin(), [...args], { cwd: repoDir, encoding: "utf8" });

/** Pushes `branch` from `repoDir` to `remote` (default `origin`), setting the upstream the first
 * time (`-u`) so a later resumed round's plain `git push` would also work. */
export function pushBranch(
  repoDir: string,
  branch: string,
  gitRunFn: GitRunFn = runGit,
  remote: string = "origin"
): void {
  gitRunFn(repoDir, ["push", "-u", remote, branch]);
}

/** The exact commit SHA `branch` currently points at in `repoDir` (`git rev-parse <branch>`). */
export function headCommitSha(repoDir: string, branch: string, gitRunFn: GitRunFn = runGit): string {
  return gitRunFn(repoDir, ["rev-parse", branch]).trim();
}

export interface PullRequestInfo {
  readonly number: number;
  readonly url: string;
}

/** Finds an existing open PR whose head is `branch` (`gh pr list --head <branch> --json
 * number,url`), or `undefined` if none exists yet. */
export function findExistingPullRequest(
  repoDir: string,
  branch: string,
  ghRunFn: GhRunFn = runGh
): PullRequestInfo | undefined {
  const output = ghRunFn(repoDir, ["pr", "list", "--head", branch, "--json", "number,url", "--state", "open"]);
  const parsed = JSON.parse(output || "[]") as Array<{ number?: unknown; url?: unknown }>;
  const first = parsed[0];
  if (first === undefined || typeof first.number !== "number" || typeof first.url !== "string") {
    return undefined;
  }
  return { number: first.number, url: first.url };
}

/** Opens a new PR from `branch` into `baseBranch` (`gh pr create --head <branch> --base
 * <baseBranch> --title <title> --body <body>`), returning its number and URL parsed from `gh`'s
 * own printed URL line. */
export function createPullRequest(
  repoDir: string,
  branch: string,
  baseBranch: string,
  title: string,
  body: string,
  ghRunFn: GhRunFn = runGh
): PullRequestInfo {
  const output = ghRunFn(repoDir, [
    "pr",
    "create",
    "--head",
    branch,
    "--base",
    baseBranch,
    "--title",
    title,
    "--body",
    body
  ]);
  const url = output.trim().split("\n").pop() ?? "";
  const match = /\/pull\/(\d+)\s*$/.exec(url);
  const number = match ? Number(match[1]) : Number.NaN;
  if (!Number.isInteger(number)) {
    throw new Error(`Could not parse a PR number from gh pr create's output: ${output}`);
  }
  return { number, url };
}

export interface OpenOrReuseOptions {
  readonly repoDir: string;
  readonly branch: string;
  readonly baseBranch: string;
  readonly title: string;
  readonly body: string;
  readonly ghRunFn?: GhRunFn;
}

/** Opens exactly one PR per experiment id: reuses the existing open PR for `branch` if one already
 * exists (`findExistingPullRequest`), otherwise creates a new one (`createPullRequest`). Since the
 * check and the create both key on `branch` -- itself named after the experiment id (`exp/<id>`) --
 * a second call for the same experiment never creates a second PR, whether this is a genuinely new
 * attempt or a re-run after a kill. */
export function openOrReusePullRequest(options: OpenOrReuseOptions): PullRequestInfo {
  const ghRunFn = options.ghRunFn ?? runGh;
  const existing = findExistingPullRequest(options.repoDir, options.branch, ghRunFn);
  if (existing !== undefined) return existing;
  return createPullRequest(options.repoDir, options.branch, options.baseBranch, options.title, options.body, ghRunFn);
}

export interface MergePullRequestOptions {
  readonly repoDir: string;
  readonly pullRequestNumber: number;
  readonly ghRunFn?: GhRunFn;
}

/** Merges a PR by number (`gh pr merge <number> --squash --delete-branch`). Only ever called by a
 * caller that has already checked `AUTO_MERGE` and every one of tests/reviewer/gate passed (see
 * Milestone 9); this function itself enforces nothing beyond issuing the merge. */
export function mergePullRequest(options: MergePullRequestOptions): void {
  const ghRunFn = options.ghRunFn ?? runGh;
  ghRunFn(options.repoDir, ["pr", "merge", String(options.pullRequestNumber), "--squash", "--delete-branch"]);
}
