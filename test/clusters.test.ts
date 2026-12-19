import assert from "node:assert/strict";
import { test } from "node:test";

import { CLUSTER_IDS, isKnownClusterId } from "../src/clusters.js";

test("CLUSTER_IDS has no duplicates", () => {
  assert.equal(new Set(CLUSTER_IDS).size, CLUSTER_IDS.length);
});

test("CLUSTER_IDS includes the two cross-cutting clusters", () => {
  assert.ok(CLUSTER_IDS.includes("false_positives"));
  assert.ok(CLUSTER_IDS.includes("wrong_class"));
});

test("CLUSTER_IDS includes every class x scale_category x gt_cm2 bucket combination", () => {
  assert.ok(CLUSTER_IDS.includes("benign_80-120_0-1"));
  assert.ok(CLUSTER_IDS.includes("malignant_160-200_5+"));
  assert.equal(CLUSTER_IDS.length, 2 * 4 * 4 + 2);
});

test("isKnownClusterId accepts every id in CLUSTER_IDS and rejects anything else", () => {
  for (const id of CLUSTER_IDS) {
    assert.equal(isKnownClusterId(id), true);
  }
  assert.equal(isKnownClusterId("not-a-real-cluster"), false);
  assert.equal(isKnownClusterId(""), false);
  assert.equal(isKnownClusterId(42), false);
  assert.equal(isKnownClusterId(null), false);
  assert.equal(isKnownClusterId(undefined), false);
});
