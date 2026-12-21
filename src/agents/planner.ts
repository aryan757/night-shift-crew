/**
 * The Planner: a real Omega agent (on `OMEGA_MODEL`) that proposes exactly one experiment from the
 * allowed catalogue (`../catalogue/experiments.ts`), targeting one of the Analyst's reported failure
 * clusters. As with the Analyst (see `analyst.ts`'s docstring), only `app.runJson` actually validates
 * a structured-output contract; `validatePlannerProposal` below is the real enforcement, run on the
 * step's raw text content, and it rejects a proposal the same way regardless of the model's own
 * wording: an unknown catalogue entry, a setting outside its allowed range, an exact repeat of a
 * past experiment, or a fourth proposal against a cluster whose last three were all rejected.
 */

import { agent, jsonObjectOutput } from "@future-agi/omega-core";
import type { OmegaAgent } from "@future-agi/omega-core";

import {
  findCatalogueEntry,
  validateSettingsAgainstEntry,
  type CatalogueEntry
} from "../catalogue/experiments.js";
import { isKnownClusterId } from "../clusters.js";
import { isClusterExhausted, isRepeatExperiment } from "../checkpoint/experiment-history.js";

export interface PlannerProposal {
  readonly experimentId: string;
  readonly catalogueEntryId: string;
  readonly settings: Readonly<Record<string, unknown>>;
  readonly targetClusterId: string;
  readonly rationale: string;
}

export const PLANNER_INSTRUCTIONS =
  "You are the Planner for an overnight model-improvement crew. You are given the Analyst's named " +
  "failure clusters and a catalogue of allowed experiments, each with the Ultralytics settings it " +
  "may change and their allowed ranges, plus the experiments already tried tonight and their " +
  "outcomes. Propose exactly ONE experiment: pick one catalogue entry id, give a value for every " +
  "setting that entry declares (within its allowed range), name which cluster id you are targeting, " +
  "and give a short rationale. Explore the WHOLE catalogue, not just augmentation and loss-weight " +
  "knobs. Training-budget and schedule levers -- especially train_longer (more epochs), " +
  "optimizer_lr, and imgsz -- are often the biggest wins when a baseline is under-trained, so try " +
  "them early rather than only after augmentation tweaks. If several recent experiments targeting " +
  "the same cluster or using the same catalogue entry were rejected, switch to a different catalogue " +
  "entry or a different lever instead of proposing another close variant of what already failed. A " +
  "global lever such as train_longer may be attributed to the most relevant cluster. Never repeat an " +
  "experiment you were told was already tried. Never propose a catalogue entry id or a cluster id " +
  "that was not given to you.";

export const plannerOutput = jsonObjectOutput<PlannerProposal>(
  {
    experimentId: "string",
    catalogueEntryId: "string",
    settings: { type: "object" },
    targetClusterId: "string",
    rationale: "string"
  },
  {
    required: ["experimentId", "catalogueEntryId", "settings", "targetClusterId", "rationale"],
    parse: (json) => json as unknown as PlannerProposal
  }
);

export function buildPlannerAgent(model: string): OmegaAgent {
  return agent({
    id: "planner",
    name: "Planner",
    instructions: PLANNER_INSTRUCTIONS,
    model,
    tools: [],
    output: plannerOutput
  });
}

export class PlannerOutputParseError extends Error {
  constructor(public readonly rawContent: string, cause: unknown) {
    super(`Planner reply was not valid JSON: ${String(cause)}`);
    this.name = "PlannerOutputParseError";
  }
}

/** Parses the Planner agent step's raw text content as JSON. Throws `PlannerOutputParseError` on
 * anything that is not parseable JSON. */
export function parsePlannerContent(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new PlannerOutputParseError(content, error);
  }
}

export type PlannerRejectionReason =
  | "malformed_proposal"
  | "unknown_catalogue_entry"
  | "invalid_settings"
  | "unknown_cluster"
  | "repeat_experiment"
  | "cluster_exhausted";

export type PlannerValidationResult =
  | { readonly ok: true; readonly proposal: PlannerProposal }
  | {
      readonly ok: false;
      readonly reason: PlannerRejectionReason;
      readonly details: readonly string[];
    };

/** The shape every field of a parsed Planner reply must have before any catalogue, cluster,
 * repeat or exhaustion check runs at all. */
function asProposal(parsed: unknown): PlannerProposal | undefined {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const { experimentId, catalogueEntryId, settings, targetClusterId, rationale } = record;
  if (
    typeof experimentId !== "string" ||
    typeof catalogueEntryId !== "string" ||
    typeof settings !== "object" ||
    settings === null ||
    Array.isArray(settings) ||
    typeof targetClusterId !== "string" ||
    typeof rationale !== "string"
  ) {
    return undefined;
  }
  return {
    experimentId,
    catalogueEntryId,
    settings: settings as Readonly<Record<string, unknown>>,
    targetClusterId,
    rationale
  };
}

/** Validates a parsed Planner reply against the catalogue, the fixed cluster-id list, and the
 * on-disk experiment history, in that order, stopping at the first failing check. Every check runs
 * on the parsed value itself, so no wording in `rationale` or elsewhere can make an otherwise
 * invalid proposal pass. */
export function validatePlannerProposal(
  parsed: unknown,
  context: { readonly catalogue: readonly CatalogueEntry[]; readonly historyPath: string }
): PlannerValidationResult {
  const proposal = asProposal(parsed);
  if (proposal === undefined) {
    return { ok: false, reason: "malformed_proposal", details: ["the reply is not a well-formed proposal object"] };
  }

  const entry = findCatalogueEntry(context.catalogue, proposal.catalogueEntryId);
  if (entry === undefined) {
    return {
      ok: false,
      reason: "unknown_catalogue_entry",
      details: [`catalogueEntryId "${proposal.catalogueEntryId}" is not in the catalogue`]
    };
  }

  const settingProblems = validateSettingsAgainstEntry(entry, proposal.settings);
  if (settingProblems.length > 0) {
    return { ok: false, reason: "invalid_settings", details: settingProblems };
  }

  if (!isKnownClusterId(proposal.targetClusterId)) {
    return {
      ok: false,
      reason: "unknown_cluster",
      details: [`targetClusterId "${proposal.targetClusterId}" is not a known cluster id`]
    };
  }

  if (isRepeatExperiment(context.historyPath, proposal.catalogueEntryId, proposal.settings)) {
    return {
      ok: false,
      reason: "repeat_experiment",
      details: [`catalogueEntryId "${proposal.catalogueEntryId}" with these exact settings was already tried`]
    };
  }

  if (isClusterExhausted(context.historyPath, proposal.targetClusterId)) {
    return {
      ok: false,
      reason: "cluster_exhausted",
      details: [`cluster "${proposal.targetClusterId}" has had three straight rejected experiments`]
    };
  }

  return { ok: true, proposal };
}
