/**
 * The no-Tirion fallback (docs/PLAN.md Milestone 7): when Tirion is unavailable (a quota/usage-
 * limit condition, or repeated connection loss), the crew keeps the night going by writing the
 * validated Planner proposal's catalogue settings directly into `configs/experiments/<id>.json`
 * with plain code -- no model call, no diff to review. The caller marks this in the experiment
 * history with `note: "fallback: no Tirion"` so a morning reader (and a later milestone's reviewer/
 * gate) can tell a fallback experiment apart from one Tirion actually wrote.
 */

import { existsSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { PlannerProposal } from "../agents/planner.js";

export const FALLBACK_NOTE = "fallback: no Tirion";

export function fallbackConfigPath(repoDir: string, experimentId: string): string {
  return join(repoDir, "configs", "experiments", `${experimentId}.json`);
}

/** Writes `proposal`'s catalogue settings to `configs/experiments/<experimentId>.json`, inside the
 * allow-list (`configs/experiments/**`), so this write itself would pass the diff guard if it were
 * ever checked against it. Refuses to overwrite an existing file for the same experiment id: a
 * fallback config is written at most once per experiment, exactly like the Tirion path's one
 * branch/PR per experiment id. */
export function writeFallbackConfig(repoDir: string, proposal: PlannerProposal): string {
  const path = fallbackConfigPath(repoDir, proposal.experimentId);
  if (existsSync(path)) {
    throw new Error(`Fallback config already exists for experiment ${proposal.experimentId}: ${path}`);
  }
  mkdirSync(dirname(path), { recursive: true });
  const document = {
    experimentId: proposal.experimentId,
    catalogueEntryId: proposal.catalogueEntryId,
    settings: proposal.settings,
    targetClusterId: proposal.targetClusterId,
    rationale: proposal.rationale,
    note: FALLBACK_NOTE
  };
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(document, null, 2) + "\n", "utf8");
  renameSync(tmpPath, path);
  return path;
}
