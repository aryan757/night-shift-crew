import assert from "node:assert/strict";
import { test } from "node:test";

import {
  EXPERIMENT_CHILD_WORKFLOW_ID,
  SHIFT_PARENT_WORKFLOW_ID,
  buildExperimentChildWorkflow,
  buildShiftWorkflow,
  buildStubTools
} from "../src/workflow.js";

test("buildExperimentChildWorkflow has the expected id and step sequence", () => {
  const workflow = buildExperimentChildWorkflow();
  assert.equal(workflow.id, EXPERIMENT_CHILD_WORKFLOW_ID);
  const nodeIds = workflow.nodes.map((node) => node.id);
  assert.deepEqual(nodeIds, ["input", "train", "evaluate", "merge", "final"]);
});

test("buildShiftWorkflow has the expected id and wraps the child workflow in a map step", () => {
  const workflow = buildShiftWorkflow();
  assert.equal(workflow.id, SHIFT_PARENT_WORKFLOW_ID);
  const nodeIds = workflow.nodes.map((node) => node.id);
  assert.deepEqual(nodeIds, ["input", "experiments", "final"]);

  const mapNode = workflow.nodes.find((node) => node.id === "experiments");
  assert.equal(mapNode?.kind, "map");
  assert.equal(mapNode?.config?.maxConcurrency, 1);
});

test("buildStubTools registers exactly the three stub tools, by name", () => {
  const registry = buildStubTools({
    experimentStorePath: "/tmp/does-not-matter.json",
    shiftStorePath: "/tmp/does-not-matter-either.json"
  });
  const names = registry.list().map((definition) => definition.name);
  assert.deepEqual(names.sort(), ["evaluate_stub", "merge_stub", "train_stub"]);
});
