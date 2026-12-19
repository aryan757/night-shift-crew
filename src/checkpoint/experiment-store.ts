/**
 * Two kinds of durable state for the per-experiment checkpoint skeleton:
 *
 * - Per-experiment, per-step idempotency records (`recordAttempt`/`isStepDone`/`markStepDone`):
 *   Omega's own map-step resume skips an entire child item once it has succeeded, but a step that
 *   was only in flight when the process died re-runs from scratch on resume (there is no durable
 *   tool journal configured — see `workflow.ts`). These records make that safe: a step checks
 *   `isStepDone` before doing its real work and skips it if already done, so a forced re-run never
 *   double-applies a side effect such as updating the night champion.
 * - The top-level shift workflow's own checkpoint (`readWorkflowCheckpoint`/`writeWorkflowCheckpoint`):
 *   the one checkpoint `AgentWorkflowRunner.resume` needs to continue the *top-level* run. A nested
 *   child workflow (one map-step item) also emits its own checkpoints through the same `onCheckpoint`
 *   hook; those must never be written here, since they name only the child's own nodes and would
 *   break a resume of the parent graph (see `shift/runner.ts`'s `workflowId` filter).
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";

export interface ExperimentStepRecord {
  readonly attempts: number;
  readonly done: boolean;
}

export type ExperimentStoreData = Record<string, Record<string, ExperimentStepRecord>>;

function readData(path: string): ExperimentStoreData {
  if (!existsSync(path)) return {};
  return JSON.parse(readFileSync(path, "utf8")) as ExperimentStoreData;
}

function writeDataAtomic(path: string, data: ExperimentStoreData): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(data, null, 2));
  renameSync(tmpPath, path);
}

/** Increments and persists the attempt counter for `experimentId`'s `step`, returning the new
 * count. Called once per real invocation of a step's work, including one that then skips (so the
 * count reflects how many times the tool was actually called, whether or not it did anything). */
export function recordAttempt(path: string, experimentId: string, step: string): number {
  const data = readData(path);
  const experiment = data[experimentId] ?? {};
  const previous = experiment[step];
  const attempts = (previous?.attempts ?? 0) + 1;
  data[experimentId] = { ...experiment, [step]: { attempts, done: previous?.done ?? false } };
  writeDataAtomic(path, data);
  return attempts;
}

/** Whether `experimentId`'s `step` has already completed its real work. */
export function isStepDone(path: string, experimentId: string, step: string): boolean {
  const data = readData(path);
  return data[experimentId]?.[step]?.done === true;
}

/** Marks `experimentId`'s `step` as done, so a later re-invocation (e.g. a forced re-run after a
 * crash) skips the real work instead of repeating it. */
export function markStepDone(path: string, experimentId: string, step: string): void {
  const data = readData(path);
  const experiment = data[experimentId] ?? {};
  const previous = experiment[step];
  data[experimentId] = { ...experiment, [step]: { attempts: previous?.attempts ?? 0, done: true } };
  writeDataAtomic(path, data);
}

/** How many times `experimentId`'s `step` was actually invoked (see `recordAttempt`); 0 if never. */
export function getAttempts(path: string, experimentId: string, step: string): number {
  const data = readData(path);
  return data[experimentId]?.[step]?.attempts ?? 0;
}

/** The top-level shift workflow's own saved checkpoint, or `null` when there is none (a fresh
 * shift, or one whose last round finished and had its checkpoint cleared). */
export function readWorkflowCheckpoint(path: string): AgentWorkflowCheckpoint | null {
  if (!existsSync(path)) return null;
  const raw = readFileSync(path, "utf8");
  const parsed = JSON.parse(raw) as AgentWorkflowCheckpoint | null;
  return parsed;
}

/** Overwrites the saved top-level checkpoint. Writes to a temp file and renames it, so a kill
 * mid-write leaves the previous checkpoint intact. */
export function writeWorkflowCheckpoint(path: string, checkpoint: AgentWorkflowCheckpoint): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(checkpoint));
  renameSync(tmpPath, path);
}

/** Clears the saved checkpoint once its round has finished successfully, so the next round starts
 * a fresh run rather than trying to resume a finished one. */
export function clearWorkflowCheckpoint(path: string): void {
  if (!existsSync(path)) return;
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, "null");
  renameSync(tmpPath, path);
}
