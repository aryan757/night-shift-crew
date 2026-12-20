/**
 * The night's experiment history: every proposal the Planner made, in order, with its outcome once
 * known. Persisted next to the shift state (see `shift-store.ts`) so it survives a kill, and used
 * for two things the Planner's validator checks before accepting a new proposal: an exact repeat of
 * a past experiment, and whether the proposal's target cluster has had three straight rejections.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export type ExperimentOutcome = "pending" | "accepted" | "rejected";

export interface ExperimentHistoryEntry {
  readonly experimentId: string;
  readonly catalogueEntryId: string;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly targetClusterId: string;
  readonly rationale: string;
  readonly proposedAt: string;
  readonly outcome: ExperimentOutcome;
  /** A short free-text note on how this experiment was carried out, when it was not the ordinary
   * Tirion path -- e.g. "fallback: no Tirion" when Tirion was unavailable and the crew wrote the
   * catalogue settings directly instead (see src/fixer/fallback.ts). Absent on the ordinary path. */
  readonly note?: string;
  /** This experiment's own worktree path, once created or found (docs/PLAN.md Milestone 10 bug
   * fix): `tirion worktree add` creates worktrees under its own fixed location
   * (`~/Tirion/Worktrees/<repo>/<slug>`), never wherever this project might otherwise guess, so
   * the path it actually returned is persisted here and reused on a retry or a restart instead of
   * being re-guessed (see `shift/orchestrator.ts`'s `ensureWorktree`). Absent until a worktree has
   * actually been created or found for this experiment. */
  readonly worktreePath?: string;
  /** How `worktreePath` was created: `"tirion"` via `tirion worktree add` (removed with `tirion
   * worktree remove`), or `"fallback"` via a plain `git worktree add` on the no-Tirion fallback
   * path (removed with `git worktree remove`). Lets a best-effort cleanup after an unexpected
   * error (see `shift/orchestrator.ts`'s `cleanupExperimentWorktreeBestEffort`) use the right
   * removal command without having to guess it from the path alone. */
  readonly worktreeMode?: "tirion" | "fallback";
}

/** How many of a cluster's most recent experiments must all be rejected before a new proposal
 * against it is refused; see docs/PLAN.md's "(Answered)" cluster-exhaustion rule. */
export const CLUSTER_EXHAUSTION_WINDOW = 3;

function readHistory(path: string): ExperimentHistoryEntry[] {
  if (!existsSync(path)) return [];
  return JSON.parse(readFileSync(path, "utf8")) as ExperimentHistoryEntry[];
}

function writeHistoryAtomic(path: string, history: readonly ExperimentHistoryEntry[]): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(history, null, 2));
  renameSync(tmpPath, path);
}

/** Every experiment proposed so far, oldest first. */
export function readExperimentHistory(path: string): ExperimentHistoryEntry[] {
  return readHistory(path);
}

/** Appends a newly accepted-by-code proposal to the history, with outcome "pending" until a later
 * milestone's reviewer/gate calls `recordExperimentOutcome`. */
export function recordProposedExperiment(
  path: string,
  entry: Omit<ExperimentHistoryEntry, "outcome" | "proposedAt"> & { readonly proposedAt?: string }
): ExperimentHistoryEntry {
  const history = readHistory(path);
  const recorded: ExperimentHistoryEntry = {
    ...entry,
    proposedAt: entry.proposedAt ?? new Date().toISOString(),
    outcome: "pending"
  };
  writeHistoryAtomic(path, [...history, recorded]);
  return recorded;
}

/** Updates a previously recorded experiment's outcome (and, optionally, its note) in place. Throws
 * if `experimentId` is not in the history, since an outcome must belong to a proposal the
 * Planner's validator already accepted. `note` is written only when given; an existing note is
 * otherwise left untouched. */
export function recordExperimentOutcome(
  path: string,
  experimentId: string,
  outcome: Exclude<ExperimentOutcome, "pending">,
  note?: string
): ExperimentHistoryEntry {
  const history = readHistory(path);
  const index = history.findIndex((entry) => entry.experimentId === experimentId);
  if (index === -1) {
    throw new Error(`No experiment history entry for experimentId ${experimentId}`);
  }
  const updated: ExperimentHistoryEntry = { ...history[index]!, outcome, ...(note !== undefined ? { note } : {}) };
  const next = [...history];
  next[index] = updated;
  writeHistoryAtomic(path, next);
  return updated;
}

/** Records `experimentId` as a loss with `note: "error: <errorMessage>"`, used by the shift's own
 * per-experiment error isolation (docs/PLAN.md Milestone 10 bug fix): an unexpected exception
 * inside one experiment must never silently vanish from the night's history, and must never stop
 * the shift from moving on to the next experiment. Creates a minimal placeholder entry first when
 * none exists yet for this experiment id (the crash happened before any proposal was ever
 * recorded) rather than throwing, unlike `recordExperimentOutcome`. */
export function recordExperimentError(path: string, experimentId: string, errorMessage: string): ExperimentHistoryEntry {
  const note = `error: ${errorMessage}`;
  const history = readHistory(path);
  const index = history.findIndex((entry) => entry.experimentId === experimentId);
  if (index === -1) {
    const placeholder: ExperimentHistoryEntry = {
      experimentId,
      catalogueEntryId: "(unknown)",
      settings: {},
      targetClusterId: "(unknown)",
      rationale: "(unknown)",
      proposedAt: new Date().toISOString(),
      outcome: "rejected",
      note
    };
    writeHistoryAtomic(path, [...history, placeholder]);
    return placeholder;
  }
  const updated: ExperimentHistoryEntry = { ...history[index]!, outcome: "rejected", note };
  const next = [...history];
  next[index] = updated;
  writeHistoryAtomic(path, next);
  return updated;
}

/** Records (or overwrites, on a retry) this experiment's own worktree path and how it was
 * created. Throws if `experimentId` is not in the history yet -- this is always called after
 * `recordProposedExperiment`, since a worktree is only ever created for an already-proposed
 * experiment. */
export function recordExperimentWorktreePath(
  path: string,
  experimentId: string,
  worktreePath: string,
  worktreeMode: "tirion" | "fallback"
): ExperimentHistoryEntry {
  const history = readHistory(path);
  const index = history.findIndex((entry) => entry.experimentId === experimentId);
  if (index === -1) {
    throw new Error(`No experiment history entry for experimentId ${experimentId}`);
  }
  const updated: ExperimentHistoryEntry = { ...history[index]!, worktreePath, worktreeMode };
  const next = [...history];
  next[index] = updated;
  writeHistoryAtomic(path, next);
  return updated;
}

/** This experiment's own previously recorded worktree path and creation mode, or `undefined` if
 * none has been recorded yet (or the experiment itself is not in the history). */
export function readExperimentWorktree(
  path: string,
  experimentId: string
): { readonly worktreePath: string; readonly worktreeMode: "tirion" | "fallback" } | undefined {
  const entry = readHistory(path).find((e) => e.experimentId === experimentId);
  if (entry?.worktreePath === undefined || entry.worktreeMode === undefined) return undefined;
  return { worktreePath: entry.worktreePath, worktreeMode: entry.worktreeMode };
}

function settingsEqual(
  a: Readonly<Record<string, unknown>>,
  b: Readonly<Record<string, unknown>>
): boolean {
  const compareStrings = (x: string, y: string): number => (x < y ? -1 : x > y ? 1 : 0);
  const aKeys = Object.keys(a).sort(compareStrings);
  const bKeys = Object.keys(b).sort(compareStrings);
  if (aKeys.length !== bKeys.length || aKeys.some((key, index) => key !== bKeys[index])) {
    return false;
  }
  return aKeys.every((key) => a[key] === b[key]);
}

/** Whether `catalogueEntryId`+`settings` exactly repeats any experiment in the history, regardless
 * of that past experiment's outcome: a proposal identical to one already tried, win or lose, is
 * never worth trying again. */
export function isRepeatExperiment(
  path: string,
  catalogueEntryId: string,
  settings: Readonly<Record<string, unknown>>
): boolean {
  const history = readHistory(path);
  return history.some(
    (entry) => entry.catalogueEntryId === catalogueEntryId && settingsEqual(entry.settings, settings)
  );
}

/** Whether `clusterId` is exhausted: it has at least `CLUSTER_EXHAUSTION_WINDOW` experiments in the
 * history, and its most recent `CLUSTER_EXHAUSTION_WINDOW` were all rejected. A cluster with fewer
 * than the window's worth of experiments, or whose most recent ones include an accepted or still-
 * pending one, is not exhausted. */
export function isClusterExhausted(path: string, clusterId: string): boolean {
  const history = readHistory(path);
  const forCluster = history.filter((entry) => entry.targetClusterId === clusterId);
  if (forCluster.length < CLUSTER_EXHAUSTION_WINDOW) return false;
  const mostRecent = forCluster.slice(-CLUSTER_EXHAUSTION_WINDOW);
  return mostRecent.every((entry) => entry.outcome === "rejected");
}
