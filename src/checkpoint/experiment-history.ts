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

/** Updates a previously recorded experiment's outcome in place. Throws if `experimentId` is not in
 * the history, since an outcome must belong to a proposal the Planner's validator already accepted. */
export function recordExperimentOutcome(
  path: string,
  experimentId: string,
  outcome: Exclude<ExperimentOutcome, "pending">
): ExperimentHistoryEntry {
  const history = readHistory(path);
  const index = history.findIndex((entry) => entry.experimentId === experimentId);
  if (index === -1) {
    throw new Error(`No experiment history entry for experimentId ${experimentId}`);
  }
  const updated: ExperimentHistoryEntry = { ...history[index]!, outcome };
  const next = [...history];
  next[index] = updated;
  writeHistoryAtomic(path, next);
  return updated;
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
