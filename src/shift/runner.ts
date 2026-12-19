/**
 * Runs one round of the shift: the stub shift workflow over a list of experiment items, resuming
 * from a saved checkpoint when one exists instead of starting over. See `src/workflow.ts` for the
 * stub steps and `src/checkpoint/` for the persisted state this reads and writes.
 */

import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import {
  AgentWorkflowRunner,
  FileWorkflowChildCheckpointStore,
  OmegaRuntime,
  ProviderRegistry
} from "@future-agi/omega-core";
import type { AgentWorkflowCheckpoint, AgentWorkflowStreamEvent, JsonValue } from "@future-agi/omega-core";

import {
  clearWorkflowCheckpoint,
  readWorkflowCheckpoint,
  writeWorkflowCheckpoint
} from "../checkpoint/experiment-store.js";
import { initShiftState, readShiftState, recordRoundCompleted, type ShiftState } from "../checkpoint/shift-store.js";
import { SHIFT_PARENT_WORKFLOW_ID, buildShiftWorkflow, buildStubTools, type StubExperimentItem } from "../workflow.js";

export interface ShiftRunnerPaths {
  readonly shiftStorePath: string;
  readonly experimentStorePath: string;
  readonly workflowCheckpointPath: string;
  readonly childCheckpointsPath: string;
}

export interface RunShiftRoundResult {
  readonly status: string;
  readonly output: unknown;
  readonly shiftState: ShiftState | null;
}

/**
 * Runs (or resumes) one pass of the shift workflow over `items`, one experiment at a time.
 *
 * On success, the saved top-level checkpoint is cleared and the shift's round counter advances by
 * one; `shiftStartedAt` never changes once a shift has started (see `initShiftState`). On any other
 * outcome (`failed` or `waiting`), the round's checkpoint stays on disk so the next call — whether
 * from the same process or, after a kill, a freshly started one — resumes exactly where it stopped.
 */
export async function runShiftRound(
  paths: ShiftRunnerPaths,
  items: readonly StubExperimentItem[]
): Promise<RunShiftRoundResult> {
  initShiftState(paths.shiftStorePath);

  const tools = buildStubTools({
    experimentStorePath: paths.experimentStorePath,
    shiftStorePath: paths.shiftStorePath
  });
  mkdirSync(dirname(paths.childCheckpointsPath), { recursive: true });
  const childCheckpoints = new FileWorkflowChildCheckpointStore(paths.childCheckpointsPath);
  const runtime = new OmegaRuntime({ tools, providers: new ProviderRegistry() });
  const workflow = buildShiftWorkflow();

  const runner = new AgentWorkflowRunner({
    runtime,
    agents: [],
    childCheckpoints,
    onCheckpoint: (
      checkpoint: AgentWorkflowCheckpoint,
      context: Pick<AgentWorkflowStreamEvent, "workflowId" | "workflowRunId" | "traceId">
    ) => {
      // onCheckpoint fires for this runner's own checkpoints AND for every nested child run (each
      // mapStep item runs its own child workflow, which shares this hook). Only the top-level
      // shift workflow's own checkpoint can resume the top-level run: a child's checkpoint names
      // only the child's own nodes (train/evaluate/merge), which the parent graph (experiments/
      // final) does not have, so saving one unconditionally would break resume with "references
      // unknown workflow node". Every other checkpoint (the children's own) is left to Omega's own
      // `childCheckpoints` store, which already tracks them for exactly this purpose.
      if (context.workflowId !== SHIFT_PARENT_WORKFLOW_ID) return;
      writeWorkflowCheckpoint(paths.workflowCheckpointPath, checkpoint);
    }
  });

  const savedCheckpoint = readWorkflowCheckpoint(paths.workflowCheckpointPath);
  // StubExperimentItem has no string index signature, so it is not structurally a JsonValue even
  // though every one of its fields is JSON-serializable; round-trip it through JSON and type the
  // result as JsonValue, which is what the workflow runner's input actually accepts at runtime.
  const runInput: { input: JsonValue } = {
    input: { items: JSON.parse(JSON.stringify(items)) as JsonValue }
  };

  const result = savedCheckpoint
    ? await runner.resume(workflow, runInput, { checkpoint: savedCheckpoint })
    : await runner.run(workflow, runInput);

  if (result.status === "succeeded") {
    clearWorkflowCheckpoint(paths.workflowCheckpointPath);
    recordRoundCompleted(paths.shiftStorePath);
  }

  return {
    status: result.status,
    output: result.output,
    shiftState: readShiftState(paths.shiftStorePath)
  };
}
