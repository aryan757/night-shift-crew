import assert from "node:assert/strict";
import { test } from "node:test";

import { judgeExperiment } from "../../src/steps/judge.js";

test("judgeExperiment returns won:false when there is no night champion yet", () => {
  const decision = judgeExperiment(0.5, null, 0.01);
  assert.equal(decision.won, false);
  assert.equal(decision.championScore, null);
  assert.equal(decision.delta, null);
});

test("judgeExperiment wins when the delta strictly exceeds the margin", () => {
  const champion = { experimentId: "exp-0", score: 0.5, mergedAt: "t0" };
  const decision = judgeExperiment(0.52, champion, 0.01);
  assert.equal(decision.won, true);
  assert.equal(decision.delta, 0.52 - 0.5);
});

test("judgeExperiment does not win when the delta exactly equals the margin", () => {
  // Use integer-friendly values so the equality is exact in floating point
  // (0.51 - 0.5 is not exactly 0.01 in IEEE754, which would make this test
  // flaky rather than a genuine check of the strict->equal boundary).
  const champion = { experimentId: "exp-0", score: 50, mergedAt: "t0" };
  const decision = judgeExperiment(51, champion, 1);
  assert.equal(decision.delta, 1);
  assert.equal(decision.won, false);
});

test("judgeExperiment does not win on a lower or equal challenger score", () => {
  const champion = { experimentId: "exp-0", score: 0.5, mergedAt: "t0" };
  assert.equal(judgeExperiment(0.5, champion, 0.01).won, false);
  assert.equal(judgeExperiment(0.3, champion, 0.01).won, false);
});
