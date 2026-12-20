/**
 * Merge semantics (docs/PLAN.md Milestone 9, FIX 1): a winning experiment's PR merges only when
 * local tests, the Reviewer, the Judge, and the PR's own SonarQube gate have ALL passed AND
 * `AUTO_MERGE=true` (the code default stays `false`). After a real merge, the LOCAL `main` branch
 * is fast-forwarded to the new `origin/main` before the next experiment's worktree is created, so
 * `tirion worktree add --from main` really branches from the merged state; only then is the night
 * champion updated. When the decision is not to merge, nothing here runs at all: the PR stays open,
 * `main` is untouched, and the night champion is not updated (a winning-but-unmerged experiment
 * never becomes the champion other experiments are compared against).
 *
 * This assumes the crew's own main checkout stays checked out on `mainBranch` for the whole night
 * (experiments run in separate `tirion worktree` checkouts, never by switching this checkout's own
 * branch), so `git merge --ff-only origin/<mainBranch>` merges into the right branch without an
 * explicit checkout first.
 */

import { type GhRunFn, type GitRunFn, mergePullRequest, runGh, runGit } from "./branch-pr.js";
import { recordNightChampion, type NightChampion } from "../checkpoint/shift-store.js";

export interface MergeDecisionInputs {
  readonly localTestsPassed: boolean;
  readonly reviewerApproved: boolean;
  readonly judgeWon: boolean;
  readonly gateStatus: "OK" | "ERROR" | "unresolved";
  readonly autoMerge: boolean;
}

/** Whether every one of the merge preconditions holds. `gateStatus` must be exactly `"OK"`:
 * `"unresolved"` (a missing/NONE/not-yet-analysed SonarQube result) is never treated as a pass,
 * matching the quality gate's own rule. */
export function shouldMerge(inputs: MergeDecisionInputs): boolean {
  return (
    inputs.autoMerge &&
    inputs.localTestsPassed &&
    inputs.reviewerApproved &&
    inputs.judgeWon &&
    inputs.gateStatus === "OK"
  );
}

export class FastForwardError extends Error {}

/** Fetches `origin` and fast-forwards the local `mainBranch` to `origin/<mainBranch>`. Throws
 * `FastForwardError` if that is not possible (the local branch has diverged) -- this should never
 * happen in this project's own flow, since only the crew itself ever pushes to `main`, but is
 * checked explicitly rather than silently force-resetting local history. */
export function fastForwardLocalMain(
  repoDir: string,
  mainBranch: string = "main",
  gitRunFn: GitRunFn = runGit
): void {
  gitRunFn(repoDir, ["fetch", "origin"]);
  try {
    gitRunFn(repoDir, ["merge", "--ff-only", `origin/${mainBranch}`]);
  } catch (error) {
    throw new FastForwardError(
      `Could not fast-forward local ${mainBranch} to origin/${mainBranch}: ${String(error)}`
    );
  }
}

export interface ApplyMergeOptions {
  readonly repoDir: string;
  readonly pullRequestNumber: number;
  readonly mainBranch?: string;
  readonly shiftStorePath: string;
  readonly champion: NightChampion;
  readonly ghRunFn?: GhRunFn;
  readonly gitRunFn?: GitRunFn;
}

export interface ApplyMergeResult {
  readonly merged: boolean;
}

/** Runs the full post-win sequence, but only when `decisionInputs` says to merge (see
 * `shouldMerge`): merges the PR (`gh pr merge --squash --delete-branch`), fast-forwards local
 * `main` to the new `origin/main`, then records `options.champion` as the night champion -- in
 * exactly that order, so a crash between the merge and the champion update leaves `main` already
 * advanced (safe to retry: the next call's `fastForwardLocalMain` and `recordNightChampion` are
 * both idempotent) rather than a champion update with no corresponding merge. Does nothing at all,
 * including never touching git or gh, when `decisionInputs` says not to merge. */
export function applyMergeDecision(
  decisionInputs: MergeDecisionInputs,
  options: ApplyMergeOptions
): ApplyMergeResult {
  if (!shouldMerge(decisionInputs)) {
    return { merged: false };
  }

  const ghRunFn = options.ghRunFn ?? runGh;
  const gitRunFn = options.gitRunFn ?? runGit;

  mergePullRequest({ repoDir: options.repoDir, pullRequestNumber: options.pullRequestNumber, ghRunFn });
  fastForwardLocalMain(options.repoDir, options.mainBranch ?? "main", gitRunFn);
  recordNightChampion(options.shiftStorePath, options.champion);

  return { merged: true };
}
