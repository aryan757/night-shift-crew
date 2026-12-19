/**
 * The Reviewer: a real Omega agent (on `OMEGA_MODEL`) that reads an experiment's diff -- already
 * cleared by the allow-list diff guard (`../allowlist/diff-guard.ts`), which runs first and whose
 * rejection is unconditional and never reaches this agent at all -- and gives a structured
 * approve/reject verdict with a reason. As with the Analyst/Planner, only `app.runJson` validates a
 * structured-output contract; `validateReviewerVerdict` below reads the step's raw text content and
 * is the real enforcement of the verdict's shape.
 */

import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agent,
  agentStep,
  defineWorkflow,
  inputStep,
  jsonObjectOutput,
  outputStep
} from "@future-agi/omega-core";
import type { ModelProvider, OmegaAgent } from "@future-agi/omega-core";

export type ReviewerVerdict = "approve" | "reject";

export interface ReviewerReply {
  readonly verdict: ReviewerVerdict;
  readonly reason: string;
}

export const REVIEWER_INSTRUCTIONS =
  "You are the Reviewer for an overnight model-improvement crew. You are given a diff that has " +
  "already passed an automatic allow-list check (it touches only vision/train/**, vision/augment/** " +
  "or configs/experiments/**), the experiment's rationale, and its local test result. Approve the " +
  "diff only if it is a reasonable, safe change that plausibly implements the stated experiment, " +
  "and the local tests passed. Reject anything that looks like it games the metric, disables a " +
  "check, hardcodes a result, or otherwise does not genuinely attempt the experiment. Reply with " +
  "exactly one verdict, \"approve\" or \"reject\", and a short reason.";

export const reviewerOutput = jsonObjectOutput<ReviewerReply>(
  {
    verdict: { type: "string", enum: ["approve", "reject"] },
    reason: { type: "string", maxLength: 500 }
  },
  { required: ["verdict", "reason"], parse: (json) => json as unknown as ReviewerReply }
);

export function buildReviewerAgent(model: string): OmegaAgent {
  return agent({
    id: "reviewer",
    name: "Reviewer",
    instructions: REVIEWER_INSTRUCTIONS,
    model,
    tools: [],
    output: reviewerOutput
  });
}

export class ReviewerOutputParseError extends Error {
  constructor(public readonly rawContent: string, cause: unknown) {
    super(`Reviewer reply was not valid JSON: ${String(cause)}`);
    this.name = "ReviewerOutputParseError";
  }
}

/** Parses the Reviewer agent step's raw text content as JSON. Throws `ReviewerOutputParseError` on
 * anything that is not parseable JSON. */
export function parseReviewerContent(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new ReviewerOutputParseError(content, error);
  }
}

export type ReviewerValidationResult =
  | { readonly ok: true; readonly reply: ReviewerReply }
  | { readonly ok: false; readonly reason: "malformed_reply" };

/** Validates a parsed Reviewer reply's shape: `verdict` must be exactly `"approve"` or `"reject"`,
 * and `reason` must be a string. A reply failing this check is treated as a rejection by the
 * caller's own policy (see `agents/pipeline.ts`'s reviewer wiring, Milestone 8), not by this
 * function -- it only reports whether the reply was well-formed. */
export function validateReviewerVerdict(parsed: unknown): ReviewerValidationResult {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "malformed_reply" };
  }
  const record = parsed as Record<string, unknown>;
  const verdict = record.verdict;
  const reason = record.reason;
  if ((verdict !== "approve" && verdict !== "reject") || typeof reason !== "string") {
    return { ok: false, reason: "malformed_reply" };
  }
  return { ok: true, reply: { verdict, reason } };
}

export const REVIEWER_WORKFLOW_ID = "reviewer-workflow";

export interface RunReviewerOptions {
  readonly model: ModelProvider;
  readonly diff: string;
  readonly rationale: string;
  readonly localTestsPassed: boolean;
}

export interface RunReviewerResult {
  readonly rawContent: string;
  readonly validation: ReviewerValidationResult;
}

/** Runs the Reviewer agent once on `options.diff` (already cleared by the allow-list diff guard)
 * and validates its reply in code (see `validateReviewerVerdict`). */
export async function runReviewer(options: RunReviewerOptions): Promise<RunReviewerResult> {
  const reviewerAgent = buildReviewerAgent(options.model.id);

  const workflow = defineWorkflow({
    id: REVIEWER_WORKFLOW_ID,
    name: "Reviewer",
    steps: [
      inputStep(),
      agentStep("reviewer", reviewerAgent, {
        input:
          "Rationale: {{input.rationale}}\nLocal tests passed: {{input.localTestsPassed}}\n\nDiff:\n{{input.diff}}"
      }),
      outputStep("final", { inputFrom: "nodes.reviewer.content" })
    ]
  }).workflow;

  const runtime = new OmegaRuntime({
    tools: new ToolRegistry(),
    providers: new ProviderRegistry().register(options.model)
  });
  const runner = new AgentWorkflowRunner({ runtime, agents: [reviewerAgent.spec] });

  const run = await runner.run(workflow, {
    input: {
      diff: options.diff,
      rationale: options.rationale,
      localTestsPassed: options.localTestsPassed
    }
  });

  if (run.status !== "succeeded") {
    throw new Error(`Reviewer workflow did not succeed: ${run.status}`);
  }

  const reviewerStep = run.steps.find((step) => step.nodeId === "reviewer");
  const output = reviewerStep?.output;
  const rawContent =
    typeof output === "string"
      ? output
      : typeof output === "object" && output !== null && "content" in output && typeof (output as { content: unknown }).content === "string"
        ? (output as { content: string }).content
        : (() => {
            throw new Error("Reviewer agent step output was not text content");
          })();

  return { rawContent, validation: validateReviewerVerdict(parseReviewerContent(rawContent)) };
}
