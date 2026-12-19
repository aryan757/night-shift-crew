/**
 * Wires the Analyst and the Planner into one two-step Omega workflow: the Analyst reads the
 * Evaluator's error-report summary and names failure clusters, then the Planner reads those
 * clusters plus a summary of the allowed catalogue and proposes one experiment. Both are real
 * `agentStep`s (see `analyst.ts`/`planner.ts`), run on one model provider passed in by the caller --
 * `OMEGA_MODEL`'s real provider in production, a `scriptedModel` in every test.
 */

import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep
} from "@future-agi/omega-core";
import type { AgentWorkflow, ModelProvider } from "@future-agi/omega-core";

import { buildAnalystAgent, parseAnalystContent, validateAnalystClusters } from "./analyst.js";
import { buildPlannerAgent, parsePlannerContent, validatePlannerProposal } from "./planner.js";
import type { AnalystValidationResult } from "./analyst.js";
import type { PlannerValidationResult } from "./planner.js";
import type { CatalogueEntry } from "../catalogue/experiments.js";

export const ANALYST_PLANNER_WORKFLOW_ID = "analyst-planner-workflow";

export function buildAnalystPlannerWorkflow(model: ModelProvider): AgentWorkflow {
  const analystAgent = buildAnalystAgent(model.id);
  const plannerAgent = buildPlannerAgent(model.id);

  return defineWorkflow({
    id: ANALYST_PLANNER_WORKFLOW_ID,
    name: "Analyst and Planner",
    steps: [
      inputStep(),
      agentStep("analyst", analystAgent, {
        input: "Error report:\n{{input.errorReportSummary}}"
      }),
      agentStep("planner", plannerAgent, {
        input: "Failure clusters:\n{{nodes.analyst.content}}\n\nAllowed catalogue:\n{{input.catalogueSummary}}"
      }),
      outputStep("final", { inputFrom: "nodes.planner.content" })
    ]
  }).workflow;
}

export interface RunAnalystAndPlannerOptions {
  readonly model: ModelProvider;
  readonly errorReportSummary: string;
  readonly catalogueSummary: string;
  readonly catalogue: readonly CatalogueEntry[];
  readonly historyPath: string;
}

export interface RunAnalystAndPlannerResult {
  readonly analystRawContent: string;
  readonly analystValidation: AnalystValidationResult;
  readonly plannerRawContent: string;
  readonly plannerValidation: PlannerValidationResult;
}

/** Runs the Analyst then the Planner once, end to end, and validates both replies in code (see
 * `analyst.ts`/`planner.ts`). Does not itself record anything to the experiment history: the
 * caller decides whether an accepted proposal is actually used, and records it (see
 * `checkpoint/experiment-history.ts`'s `recordProposedExperiment`). */
export async function runAnalystAndPlanner(
  options: RunAnalystAndPlannerOptions
): Promise<RunAnalystAndPlannerResult> {
  const workflow = buildAnalystPlannerWorkflow(options.model);
  const analystAgent = buildAnalystAgent(options.model.id);
  const plannerAgent = buildPlannerAgent(options.model.id);

  const runtime = new OmegaRuntime({
    tools: new ToolRegistry(),
    providers: new ProviderRegistry().register(options.model)
  });
  const runner = new AgentWorkflowRunner({ runtime, agents: [analystAgent.spec, plannerAgent.spec] });

  const run = await runner.run(workflow, {
    input: {
      errorReportSummary: options.errorReportSummary,
      catalogueSummary: options.catalogueSummary
    }
  });

  if (run.status !== "succeeded") {
    throw new Error(`Analyst/Planner workflow did not succeed: ${run.status}`);
  }

  const analystStep = run.steps.find((step) => step.nodeId === "analyst");
  const plannerStep = run.steps.find((step) => step.nodeId === "planner");
  const analystRawContent = contentOf(analystStep?.output);
  const plannerRawContent = contentOf(plannerStep?.output);

  const analystValidation = validateAnalystClusters(parseAnalystContent(analystRawContent));
  const plannerValidation = validatePlannerProposal(parsePlannerContent(plannerRawContent), {
    catalogue: options.catalogue,
    historyPath: options.historyPath
  });

  return { analystRawContent, analystValidation, plannerRawContent, plannerValidation };
}

function contentOf(output: unknown): string {
  if (typeof output === "string") return output;
  if (typeof output === "object" && output !== null && "content" in output) {
    const content = (output as { content: unknown }).content;
    if (typeof content === "string") return content;
  }
  throw new Error("Agent step output was not text content");
}
