import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AnalystOutputParseError,
  buildAnalystAgent,
  parseAnalystContent,
  validateAnalystClusters
} from "../../src/agents/analyst.js";

test("buildAnalystAgent names the agent 'analyst' and carries the given model id", () => {
  const agentDef = buildAnalystAgent("test-model");
  assert.equal(agentDef.spec.id, "analyst");
  assert.equal(agentDef.spec.model, "test-model");
});

test("parseAnalystContent parses valid JSON text", () => {
  const parsed = parseAnalystContent('{"clusters":[]}');
  assert.deepEqual(parsed, { clusters: [] });
});

test("parseAnalystContent throws AnalystOutputParseError on non-JSON text", () => {
  assert.throws(() => parseAnalystContent("not json"), AnalystOutputParseError);
});

test("validateAnalystClusters accepts every candidate with a known cluster id", () => {
  const result = validateAnalystClusters({
    clusters: [
      { clusterId: "false_positives", evidence: "lots of extra boxes" },
      { clusterId: "benign_80-120_0-1", evidence: "small benign tumours missed" }
    ]
  });
  assert.equal(result.validClusters.length, 2);
  assert.deepEqual(result.rejectedClusterIds, []);
});

test("validateAnalystClusters rejects a candidate with an unknown cluster id, regardless of its evidence text", () => {
  const result = validateAnalystClusters({
    clusters: [
      { clusterId: "totally-made-up-cluster", evidence: "the model is very confident about this one" },
      { clusterId: "wrong_class", evidence: "real evidence" }
    ]
  });
  assert.deepEqual(result.rejectedClusterIds, ["totally-made-up-cluster"]);
  assert.equal(result.validClusters.length, 1);
  assert.equal(result.validClusters[0]!.clusterId, "wrong_class");
});

test("validateAnalystClusters treats a non-object parsed value as having no clusters", () => {
  assert.deepEqual(validateAnalystClusters("not an object"), { validClusters: [], rejectedClusterIds: [] });
  assert.deepEqual(validateAnalystClusters(null), { validClusters: [], rejectedClusterIds: [] });
  assert.deepEqual(validateAnalystClusters({ notClusters: [] }), { validClusters: [], rejectedClusterIds: [] });
});

test("validateAnalystClusters ignores a non-object entry inside the clusters array", () => {
  const result = validateAnalystClusters({ clusters: ["not an object", { clusterId: "wrong_class", evidence: "e" }] });
  assert.equal(result.validClusters.length, 1);
  assert.equal(result.rejectedClusterIds.length, 0);
});
