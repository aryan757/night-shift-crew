/**
 * The Analyst: a real Omega agent (on `OMEGA_MODEL`) that reads the Evaluator's grouped error
 * report and names a few failure clusters, each from the fixed list in `../clusters.ts`, with a
 * short piece of evidence for picking it.
 *
 * `output: jsonObjectOutput(...)` appends the contract to the agent's instructions, so the model is
 * shown the exact cluster-id enum and the reply shape expected -- but only `app.runJson` actually
 * validates a structured-output contract (an `agentStep` in a workflow returns plain text, by
 * Omega's own design: see docs/public-docs/help/known-issues.md#only-runjson-validates-structured-output).
 * `validateAnalystClusters` below is the real enforcement: it parses the step's raw text content
 * itself and drops any cluster whose id is not in `CLUSTER_IDS`, independent of what the model wrote
 * or claimed.
 */

import { agent, jsonObjectOutput } from "@future-agi/omega-core";
import type { OmegaAgent } from "@future-agi/omega-core";

import { CLUSTER_IDS, isKnownClusterId } from "../clusters.js";

export interface AnalystClusterCandidate {
  readonly clusterId: string;
  readonly evidence: string;
}

export interface AnalystOutput {
  readonly clusters: readonly AnalystClusterCandidate[];
}

export const ANALYST_INSTRUCTIONS =
  "You are the Analyst for an overnight model-improvement crew. You are given a grouped error " +
  "report from evaluating a breast-tumour detector on its validation split: counts of missed " +
  "tumours, false detections and wrong-class matches, grouped by class, by scale_category and by " +
  "tumour size (gt cm2). Name the 1 to 3 failure clusters that most need attention. Each cluster " +
  "id must be exactly one of the ids you were given in the schema; invent no new ids. Give each a " +
  "short piece of evidence (one sentence) from the numbers you were shown.";

export const analystOutput = jsonObjectOutput<AnalystOutput>(
  {
    clusters: [
      {
        clusterId: { type: "string", enum: [...CLUSTER_IDS] },
        evidence: { type: "string", maxLength: 500 }
      }
    ]
  },
  { required: ["clusters"], parse: (json) => json as unknown as AnalystOutput }
);

export function buildAnalystAgent(model: string): OmegaAgent {
  return agent({
    id: "analyst",
    name: "Analyst",
    instructions: ANALYST_INSTRUCTIONS,
    model,
    tools: [],
    output: analystOutput
  });
}

export class AnalystOutputParseError extends Error {
  constructor(public readonly rawContent: string, cause: unknown) {
    super(`Analyst reply was not valid JSON: ${String(cause)}`);
    this.name = "AnalystOutputParseError";
  }
}

/** Parses the Analyst agent step's raw text content as JSON. Throws `AnalystOutputParseError` on
 * anything that is not parseable JSON; it does not itself check the parsed shape (see
 * `validateAnalystClusters` for that). */
export function parseAnalystContent(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new AnalystOutputParseError(content, error);
  }
}

export interface AnalystValidationResult {
  readonly validClusters: readonly AnalystClusterCandidate[];
  readonly rejectedClusterIds: readonly string[];
}

/** Keeps only the cluster candidates whose `clusterId` is in `CLUSTER_IDS`, and separately lists
 * the ids of every candidate that was rejected for not being a known cluster id -- enforced here in
 * code, independent of the model's own text (see this module's docstring). A candidate with a
 * non-string `evidence`, or the parsed value not being `{ clusters: [...] }` at all, is treated as
 * having no valid clusters. */
export function validateAnalystClusters(parsed: unknown): AnalystValidationResult {
  const candidates = extractClusterCandidates(parsed);
  const validClusters: AnalystClusterCandidate[] = [];
  const rejectedClusterIds: string[] = [];

  for (const candidate of candidates) {
    if (isKnownClusterId(candidate.clusterId)) {
      validClusters.push({ clusterId: candidate.clusterId, evidence: candidate.evidence });
    } else {
      rejectedClusterIds.push(String(candidate.clusterId));
    }
  }

  return { validClusters, rejectedClusterIds };
}

function extractClusterCandidates(parsed: unknown): { clusterId: unknown; evidence: string }[] {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return [];
  const clusters = (parsed as Record<string, unknown>).clusters;
  if (!Array.isArray(clusters)) return [];
  return clusters
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    .map((entry) => ({
      clusterId: entry.clusterId,
      evidence: typeof entry.evidence === "string" ? entry.evidence : ""
    }));
}
