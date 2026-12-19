import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { readShiftState } from "../../src/checkpoint/shift-store.js";
import { readWorkflowCheckpoint } from "../../src/checkpoint/experiment-store.js";
import { runShiftRound, type ShiftRunnerPaths } from "../../src/shift/runner.js";
import { attemptsFor } from "../../src/workflow.js";

let dir: string;
let paths: ShiftRunnerPaths;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-shift-runner-"));
  paths = {
    shiftStorePath: join(dir, "shift-state.json"),
    experimentStorePath: join(dir, "experiment-store.json"),
    workflowCheckpointPath: join(dir, "workflow-checkpoint.json"),
    childCheckpointsPath: join(dir, "child-checkpoints.json")
  };
});

afterEach(() => {
  delete process.env.NSV_KILL_TEST_FAIL_EXPERIMENT_ID;
  delete process.env.NSV_KILL_TEST_DELAY_EXPERIMENT_ID;
  delete process.env.NSV_KILL_TEST_DELAY_MS;
  rmSync(dir, { recursive: true, force: true });
});

const ITEMS = [
  { experimentId: "exp-1", score: 1 },
  { experimentId: "exp-2", score: 2 },
  { experimentId: "exp-3", score: 3 }
];

test("a round with no failures succeeds, advances the round counter, and picks the highest-score champion", async () => {
  const result = await runShiftRound(paths, ITEMS);

  assert.equal(result.status, "succeeded");
  assert.equal(result.shiftState?.roundNumber, 1);
  assert.equal(result.shiftState?.nightChampion?.experimentId, "exp-3");
  assert.equal(result.shiftState?.nightChampion?.score, 3);

  // The round finished successfully, so its checkpoint is cleared: nothing left to resume.
  assert.equal(readWorkflowCheckpoint(paths.workflowCheckpointPath), null);

  for (const item of ITEMS) {
    assert.equal(attemptsFor(paths.experimentStorePath, item.experimentId, "train"), 1);
    assert.equal(attemptsFor(paths.experimentStorePath, item.experimentId, "evaluate"), 1);
    assert.equal(attemptsFor(paths.experimentStorePath, item.experimentId, "merge"), 1);
  }
});

test("initShiftState starts the shift on the first call; a second call to the same paths keeps it", async () => {
  const first = await runShiftRound(paths, ITEMS);
  const startedAt = first.shiftState?.shiftStartedAt;
  assert.ok(startedAt);

  // A later round against the same shift store keeps the same shiftStartedAt and advances the
  // round counter further, rather than starting a new shift.
  const second = await runShiftRound(paths, ITEMS);
  assert.equal(second.shiftState?.shiftStartedAt, startedAt);
  assert.equal(second.shiftState?.roundNumber, 2);
});

test("a failure mid-round leaves the checkpoint saved and does not advance the round or clear it", async () => {
  process.env.NSV_KILL_TEST_FAIL_EXPERIMENT_ID = "exp-2";

  const failed = await runShiftRound(paths, ITEMS);
  assert.equal(failed.status, "failed");
  assert.equal(failed.shiftState?.roundNumber, 0);
  assert.notEqual(readWorkflowCheckpoint(paths.workflowCheckpointPath), null);

  // exp-1 (before the failing item) already succeeded as a map item.
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-1", "train"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-1", "evaluate"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-1", "merge"), 1);
  // exp-2's train succeeded before its evaluate threw; evaluate was attempted once (and failed).
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-2", "train"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-2", "evaluate"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-2", "merge"), 0);
  // exp-3, after the failing item, never started.
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-3", "train"), 0);
});

test("resuming after a mid-round failure does not re-run the already-succeeded item, and finishes the round", async () => {
  process.env.NSV_KILL_TEST_FAIL_EXPERIMENT_ID = "exp-2";
  await runShiftRound(paths, ITEMS);
  delete process.env.NSV_KILL_TEST_FAIL_EXPERIMENT_ID;

  const resumed = await runShiftRound(paths, ITEMS);

  assert.equal(resumed.status, "succeeded");
  assert.equal(resumed.shiftState?.roundNumber, 1);
  assert.equal(resumed.shiftState?.nightChampion?.experimentId, "exp-3");
  assert.equal(readWorkflowCheckpoint(paths.workflowCheckpointPath), null);

  const output = resumed.output as Array<{ experimentId: string; merged: boolean }>;
  assert.deepEqual(
    output.map((entry) => entry.experimentId),
    ["exp-1", "exp-2", "exp-3"]
  );

  // exp-1 was already a fully succeeded map item before the resume: Omega's own map-step resume
  // skips it entirely, so its steps were never invoked a second time.
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-1", "train"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-1", "evaluate"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-1", "merge"), 1);

  // exp-2's train had already completed inside its own child workflow before the failure, so it is
  // not re-run on resume; its evaluate step was in flight (it had thrown, not succeeded) and does
  // re-run, exactly once more, and this time succeeds.
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-2", "train"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-2", "evaluate"), 2);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-2", "merge"), 1);

  // exp-3 never started before the failure and runs exactly once after the resume.
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-3", "train"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-3", "evaluate"), 1);
  assert.equal(attemptsFor(paths.experimentStorePath, "exp-3", "merge"), 1);
});

test("the night champion set before a mid-round failure survives the failure and the resume unchanged", async () => {
  process.env.NSV_KILL_TEST_FAIL_EXPERIMENT_ID = "exp-2";
  const failed = await runShiftRound(paths, ITEMS);

  // exp-1 (score 1) already merged and became the champion before exp-2 failed.
  assert.equal(failed.shiftState?.nightChampion?.experimentId, "exp-1");
  assert.equal(failed.shiftState?.nightChampion?.score, 1);

  // Reading the shift state directly, as a freshly restarted process would, shows the same
  // champion: it was never lost by the failure.
  const rereadAfterFailure = readShiftState(paths.shiftStorePath);
  assert.equal(rereadAfterFailure?.nightChampion?.experimentId, "exp-1");

  delete process.env.NSV_KILL_TEST_FAIL_EXPERIMENT_ID;
  const resumed = await runShiftRound(paths, ITEMS);
  // exp-3 (score 3) wins once the round finishes.
  assert.equal(resumed.shiftState?.nightChampion?.experimentId, "exp-3");
});
