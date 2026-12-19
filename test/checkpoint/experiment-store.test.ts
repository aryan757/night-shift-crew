import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  clearWorkflowCheckpoint,
  getAttempts,
  isStepDone,
  markStepDone,
  readWorkflowCheckpoint,
  recordAttempt,
  writeWorkflowCheckpoint
} from "../../src/checkpoint/experiment-store.js";

let dir: string;
let storePath: string;
let checkpointPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-experiment-store-"));
  storePath = join(dir, "experiment-store.json");
  checkpointPath = join(dir, "checkpoint.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("isStepDone is false and getAttempts is 0 for a step that was never touched", () => {
  assert.equal(isStepDone(storePath, "exp-1", "train"), false);
  assert.equal(getAttempts(storePath, "exp-1", "train"), 0);
});

test("recordAttempt increments and persists the attempt count, independent of done", () => {
  assert.equal(recordAttempt(storePath, "exp-1", "train"), 1);
  assert.equal(recordAttempt(storePath, "exp-1", "train"), 2);
  assert.equal(getAttempts(storePath, "exp-1", "train"), 2);
  assert.equal(isStepDone(storePath, "exp-1", "train"), false);
});

test("markStepDone sets done without resetting the attempt count", () => {
  recordAttempt(storePath, "exp-1", "evaluate");
  recordAttempt(storePath, "exp-1", "evaluate");
  markStepDone(storePath, "exp-1", "evaluate");

  assert.equal(isStepDone(storePath, "exp-1", "evaluate"), true);
  assert.equal(getAttempts(storePath, "exp-1", "evaluate"), 2);
});

test("steps of different experiments and different steps of the same experiment stay independent", () => {
  recordAttempt(storePath, "exp-1", "train");
  markStepDone(storePath, "exp-1", "train");
  recordAttempt(storePath, "exp-1", "evaluate");
  recordAttempt(storePath, "exp-2", "train");

  assert.equal(isStepDone(storePath, "exp-1", "train"), true);
  assert.equal(isStepDone(storePath, "exp-1", "evaluate"), false);
  assert.equal(isStepDone(storePath, "exp-2", "train"), false);
  assert.equal(getAttempts(storePath, "exp-2", "train"), 1);
});

test("readWorkflowCheckpoint returns null when no checkpoint file exists", () => {
  assert.equal(readWorkflowCheckpoint(checkpointPath), null);
});

test("writeWorkflowCheckpoint and readWorkflowCheckpoint round-trip an arbitrary JSON value", () => {
  const checkpoint = { id: "ckpt-1", phase: "after_superstep", superstep: 2 };
  writeWorkflowCheckpoint(checkpointPath, checkpoint as never);
  assert.deepEqual(readWorkflowCheckpoint(checkpointPath), checkpoint);
});

test("clearWorkflowCheckpoint on a missing file is a no-op", () => {
  clearWorkflowCheckpoint(checkpointPath); // no exception
  assert.equal(readWorkflowCheckpoint(checkpointPath), null);
});

test("clearWorkflowCheckpoint replaces an existing checkpoint with null", () => {
  writeWorkflowCheckpoint(checkpointPath, { id: "ckpt-1" } as never);
  clearWorkflowCheckpoint(checkpointPath);
  assert.equal(readWorkflowCheckpoint(checkpointPath), null);
});
