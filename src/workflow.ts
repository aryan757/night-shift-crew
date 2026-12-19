/**
 * The per-experiment checkpoint skeleton: a stub child workflow (train, evaluate, merge) run once
 * per experiment via `mapStep` with `maxConcurrency: 1`, under a parent "shift" workflow. Every step
 * here is a stub tool: no real training, no LLM, no Tirion. Milestone 5 proves the checkpoint and
 * resume mechanics this crew's real agents and tools will later run inside.
 *
 * No durable tool journal is configured (`AgentWorkflowRunnerOptions.journal`), so a tool step that
 * was in flight when the process died re-runs from scratch on resume — Omega warns
 * `OMEGA_WORKFLOW_TOOL_JOURNAL_ABSENT` about exactly this. Rather than adding a tool journal, every
 * stub step is made idempotent through `checkpoint/experiment-store.ts`: it checks `isStepDone`
 * before doing its real work, so a forced re-run never double-applies a side effect such as
 * updating the night champion. An already-*succeeded* child item (one whose whole train/evaluate/
 * merge sequence finished before a crash) is never re-run at all — Omega's own `mapStep` resume
 * skips it entirely, without this project's help.
 */

import {
  ToolRegistry,
  defineWorkflow,
  inputStep,
  mapStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import type { AgentWorkflow } from "@future-agi/omega-core";

import { getAttempts, isStepDone, markStepDone, recordAttempt } from "./checkpoint/experiment-store.js";
import { recordNightChampion, type NightChampion } from "./checkpoint/shift-store.js";

/** One experiment's stub input: an id and a deterministic score its evaluate step reports. */
export interface StubExperimentItem {
  readonly experimentId: string;
  readonly score: number;
}

export interface StubWorkflowPaths {
  readonly experimentStorePath: string;
  readonly shiftStorePath: string;
}

/**
 * Test-only hook: when `NSV_KILL_TEST_DELAY_EXPERIMENT_ID` names this experiment and
 * `NSV_KILL_TEST_DELAY_MS` is a positive number, the evaluate step sleeps for that long before
 * finishing, giving a kill test a real window to send a real SIGKILL to the process while this
 * experiment's evaluate step is genuinely in flight. A no-op (returns immediately) whenever those
 * environment variables are unset, which is every run outside that one test.
 */
async function maybeDelayForKillTest(experimentId: string): Promise<void> {
  const targetId = process.env.NSV_KILL_TEST_DELAY_EXPERIMENT_ID;
  if (targetId !== experimentId) return;
  const delayMs = Number(process.env.NSV_KILL_TEST_DELAY_MS ?? "0");
  if (!Number.isFinite(delayMs) || delayMs <= 0) return;
  await new Promise<void>((resolve) => setTimeout(resolve, delayMs));
}

/**
 * Test-only hook: when `NSV_KILL_TEST_FAIL_EXPERIMENT_ID` names this experiment, the evaluate step
 * throws once (tracked by its own "evaluate-fail-once" attempt flag, so a resumed retry does not
 * throw again). Used by an in-process test to exercise `AgentWorkflowRunner.resume`'s branch
 * without needing an OS-level kill. A no-op whenever that environment variable is unset.
 */
function shouldFailOnceForTest(experimentStorePath: string, experimentId: string): boolean {
  const targetId = process.env.NSV_KILL_TEST_FAIL_EXPERIMENT_ID;
  if (targetId !== experimentId) return false;
  if (isStepDone(experimentStorePath, experimentId, "evaluate-fail-once")) return false;
  markStepDone(experimentStorePath, experimentId, "evaluate-fail-once");
  return true;
}

export function buildStubTools(paths: StubWorkflowPaths): ToolRegistry {
  const trainStub = tool({
    name: "train_stub",
    description: "Stub training step for the checkpoint skeleton; no real training runs here.",
    inputSchema: { experimentId: "string" },
    execute: async ({ experimentId }: { experimentId: string }) => {
      recordAttempt(paths.experimentStorePath, experimentId, "train");
      if (isStepDone(paths.experimentStorePath, experimentId, "train")) {
        return { experimentId, trained: true, skipped: true };
      }
      markStepDone(paths.experimentStorePath, experimentId, "train");
      return { experimentId, trained: true, skipped: false };
    }
  });

  const evaluateStub = tool({
    name: "evaluate_stub",
    description: "Stub evaluation step; reports the deterministic score its input was given.",
    inputSchema: { experimentId: "string", score: "number" },
    execute: async ({ experimentId, score }: { experimentId: string; score: number }) => {
      recordAttempt(paths.experimentStorePath, experimentId, "evaluate");
      if (isStepDone(paths.experimentStorePath, experimentId, "evaluate")) {
        return { experimentId, score, evaluated: true, skipped: true };
      }
      if (shouldFailOnceForTest(paths.experimentStorePath, experimentId)) {
        throw new Error(`simulated failure for ${experimentId} (test hook)`);
      }
      await maybeDelayForKillTest(experimentId);
      markStepDone(paths.experimentStorePath, experimentId, "evaluate");
      return { experimentId, score, evaluated: true, skipped: false };
    }
  });

  const mergeStub = tool({
    name: "merge_stub",
    description: "Stub merge step: updates the night champion when this experiment's score wins.",
    inputSchema: { experimentId: "string", score: "number" },
    execute: async ({ experimentId, score }: { experimentId: string; score: number }) => {
      recordAttempt(paths.experimentStorePath, experimentId, "merge");
      if (isStepDone(paths.experimentStorePath, experimentId, "merge")) {
        return { experimentId, score, merged: true, skipped: true };
      }
      const champion: NightChampion = {
        experimentId,
        score,
        mergedAt: new Date().toISOString()
      };
      recordNightChampion(paths.shiftStorePath, champion);
      markStepDone(paths.experimentStorePath, experimentId, "merge");
      return { experimentId, score, merged: true, skipped: false };
    }
  });

  const registry = new ToolRegistry();
  registry.register(trainStub);
  registry.register(evaluateStub);
  registry.register(mergeStub);
  return registry;
}

/** How many times `experimentId`'s `step` tool was actually invoked; re-exported for tests. */
export function attemptsFor(experimentStorePath: string, experimentId: string, step: string): number {
  return getAttempts(experimentStorePath, experimentId, step);
}

export const EXPERIMENT_CHILD_WORKFLOW_ID = "experiment-workflow";
export const SHIFT_PARENT_WORKFLOW_ID = "shift-workflow";

/** The per-experiment child workflow: train -> evaluate -> merge -> final. Runs once per item of
 * the shift workflow's `mapStep`. */
export function buildExperimentChildWorkflow(): AgentWorkflow {
  return defineWorkflow({
    id: EXPERIMENT_CHILD_WORKFLOW_ID,
    name: "Experiment workflow (stub)",
    steps: [
      inputStep(),
      toolStep("train", "train_stub", {
        arguments: { experimentId: "{{input.experimentId}}" }
      }),
      toolStep("evaluate", "evaluate_stub", {
        arguments: { experimentId: "{{input.experimentId}}", score: "{{input.score}}" }
      }),
      toolStep("merge", "merge_stub", {
        arguments: { experimentId: "{{input.experimentId}}", score: "{{input.score}}" }
      }),
      outputStep("final", { inputFrom: "nodes.merge.content" })
    ]
  }).workflow;
}

/** The shift's own top-level workflow: one `mapStep` over the night's experiment list, one item at
 * a time (`maxConcurrency: 1`), each item running `buildExperimentChildWorkflow()`. */
export function buildShiftWorkflow(): AgentWorkflow {
  const child = buildExperimentChildWorkflow();
  return defineWorkflow({
    id: SHIFT_PARENT_WORKFLOW_ID,
    name: "Shift workflow (stub)",
    steps: [
      inputStep(),
      mapStep("experiments", child, { inputFrom: "input.items", maxConcurrency: 1 }),
      outputStep("final", { inputFrom: "nodes.experiments" })
    ]
  }).workflow;
}
