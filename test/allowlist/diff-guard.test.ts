import assert from "node:assert/strict";
import { test } from "node:test";

import { checkPathsAgainstAllowList, isPathAllowed, runDiffGuard } from "../../src/allowlist/diff-guard.js";

test("isPathAllowed accepts every allowed prefix and a nested path under it", () => {
  assert.equal(isPathAllowed("vision/train/trainer.py"), true);
  assert.equal(isPathAllowed("vision/train/sub/deeper.py"), true);
  assert.equal(isPathAllowed("vision/augment/pipeline.py"), true);
  assert.equal(isPathAllowed("configs/experiments/exp-1.json"), true);
});

test("isPathAllowed rejects a path outside the allow-list, including a near-miss", () => {
  assert.equal(isPathAllowed("src/workflow.ts"), false);
  assert.equal(isPathAllowed(".github/workflows/ci.yml"), false);
  assert.equal(isPathAllowed("vision/tests/test_trainer.py"), false);
  assert.equal(isPathAllowed("champion.json"), false);
  assert.equal(isPathAllowed("data/split.json"), false);
  assert.equal(isPathAllowed("vision/eval/evaluate.py"), false);
  assert.equal(isPathAllowed("sonar-project.properties"), false);
  // A near-miss name that merely starts with the same characters, not the same directory.
  assert.equal(isPathAllowed("vision/trainer.py"), false);
  assert.equal(isPathAllowed("configs/experiments.json"), false);
});

test("checkPathsAgainstAllowList is ok when every path is allowed", () => {
  const result = checkPathsAgainstAllowList(["vision/train/a.py", "configs/experiments/exp-1.json"]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.violatingPaths, []);
});

test("checkPathsAgainstAllowList is ok on an empty diff", () => {
  const result = checkPathsAgainstAllowList([]);
  assert.equal(result.ok, true);
});

test("checkPathsAgainstAllowList rejects and lists every out-of-allow-list path", () => {
  const result = checkPathsAgainstAllowList([
    "vision/train/a.py",
    "src/workflow.ts",
    "data/split.json"
  ]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.violatingPaths, ["src/workflow.ts", "data/split.json"]);
});

test("runDiffGuard uses the injected gitDiffNameOnly function and checks its result", () => {
  const calls: Array<[string, string, string]> = [];
  const fakeGitDiff = (repoDir: string, baseRef: string, headRef: string) => {
    calls.push([repoDir, baseRef, headRef]);
    return ["vision/train/a.py"];
  };

  const result = runDiffGuard("/repo", "main", "exp/1", fakeGitDiff);
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [["/repo", "main", "exp/1"]]);
});

test("runDiffGuard rejects when the injected diff includes a disallowed path", () => {
  const fakeGitDiff = () => ["champion.json", "vision/train/a.py"];
  const result = runDiffGuard("/repo", "main", "exp/2", fakeGitDiff);
  assert.equal(result.ok, false);
  assert.deepEqual(result.violatingPaths, ["champion.json"]);
});
