import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { readShiftState } from "../../src/checkpoint/shift-store.js";
import { applyMergeDecision, fastForwardLocalMain, FastForwardError, shouldMerge } from "../../src/git/merge.js";
import type { GhRunFn, GitRunFn } from "../../src/git/branch-pr.js";

test("shouldMerge requires AUTO_MERGE true and every other precondition", () => {
  const base = { localTestsPassed: true, reviewerApproved: true, judgeWon: true, gateStatus: "OK" as const, autoMerge: true };
  assert.equal(shouldMerge(base), true);
  assert.equal(shouldMerge({ ...base, autoMerge: false }), false);
  assert.equal(shouldMerge({ ...base, localTestsPassed: false }), false);
  assert.equal(shouldMerge({ ...base, reviewerApproved: false }), false);
  assert.equal(shouldMerge({ ...base, judgeWon: false }), false);
  assert.equal(shouldMerge({ ...base, gateStatus: "ERROR" }), false);
  assert.equal(shouldMerge({ ...base, gateStatus: "unresolved" }), false);
});

test("fastForwardLocalMain fetches then merges --ff-only origin/<mainBranch>", () => {
  const calls: string[][] = [];
  const gitRunFn: GitRunFn = (_repoDir, args) => {
    calls.push([...args]);
    return "";
  };
  fastForwardLocalMain("/repo", "main", gitRunFn);
  assert.deepEqual(calls, [["fetch", "origin"], ["merge", "--ff-only", "origin/main"]]);
});

test("fastForwardLocalMain throws FastForwardError when the merge is not a fast-forward", () => {
  const gitRunFn: GitRunFn = (_repoDir, args) => {
    if (args[0] === "merge") throw new Error("not possible to fast-forward");
    return "";
  };
  assert.throws(() => fastForwardLocalMain("/repo", "main", gitRunFn), FastForwardError);
});

let dir: string;
let shiftStorePath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-merge-"));
  shiftStorePath = join(dir, "shift-state.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const WIN_DECISION = {
  localTestsPassed: true,
  reviewerApproved: true,
  judgeWon: true,
  gateStatus: "OK" as const,
  autoMerge: true
};

test("two consecutive winning experiments: each merges, advances local main, and updates the champion", () => {
  const state = { localMainSha: "sha0", originMainSha: "sha0", mergedPrs: [] as number[] };

  const gitRunFn: GitRunFn = (_repoDir, args) => {
    if (args[0] === "fetch") return "";
    if (args[0] === "merge" && args[1] === "--ff-only") {
      state.localMainSha = state.originMainSha;
      return "";
    }
    throw new Error(`unexpected git args: ${args.join(" ")}`);
  };
  const ghRunFn: GhRunFn = (_repoDir, args) => {
    if (args[0] === "pr" && args[1] === "merge") {
      state.mergedPrs.push(Number(args[2]));
      return "";
    }
    throw new Error(`unexpected gh args: ${args.join(" ")}`);
  };

  state.originMainSha = "sha1"; // merging PR 1 (via the real GitHub squash-merge) advances origin/main
  const result1 = applyMergeDecision(WIN_DECISION, {
    repoDir: "/repo",
    pullRequestNumber: 1,
    shiftStorePath,
    champion: { experimentId: "exp-1", score: 10, mergedAt: "t1" },
    ghRunFn,
    gitRunFn
  });
  assert.equal(result1.merged, true);
  assert.equal(state.localMainSha, "sha1");
  assert.deepEqual(state.mergedPrs, [1]);
  assert.equal(readShiftState(shiftStorePath)?.nightChampion?.experimentId, "exp-1");

  state.originMainSha = "sha2"; // the second PR's merge advances origin/main again
  const result2 = applyMergeDecision(WIN_DECISION, {
    repoDir: "/repo",
    pullRequestNumber: 2,
    shiftStorePath,
    champion: { experimentId: "exp-2", score: 20, mergedAt: "t2" },
    ghRunFn,
    gitRunFn
  });
  assert.equal(result2.merged, true);
  assert.equal(state.localMainSha, "sha2"); // the NEXT experiment's --from main now sees sha2
  assert.deepEqual(state.mergedPrs, [1, 2]);
  assert.equal(readShiftState(shiftStorePath)?.nightChampion?.experimentId, "exp-2");
});

test("AUTO_MERGE=false: the PR is left open, main is untouched, and the champion is not updated", () => {
  let gitOrGhCalled = false;
  const gitRunFn: GitRunFn = () => {
    gitOrGhCalled = true;
    return "";
  };
  const ghRunFn: GhRunFn = () => {
    gitOrGhCalled = true;
    return "";
  };

  const result = applyMergeDecision(
    { ...WIN_DECISION, autoMerge: false },
    {
      repoDir: "/repo",
      pullRequestNumber: 7,
      shiftStorePath,
      champion: { experimentId: "exp-7", score: 99, mergedAt: "t7" },
      ghRunFn,
      gitRunFn
    }
  );

  assert.equal(result.merged, false);
  assert.equal(gitOrGhCalled, false); // never touches git or gh at all
  assert.equal(readShiftState(shiftStorePath), null); // no shift state was even created
});

test("a non-win (e.g. the gate was unresolved) never merges, even with AUTO_MERGE=true", () => {
  let called = false;
  const gitRunFn: GitRunFn = () => {
    called = true;
    return "";
  };
  const result = applyMergeDecision(
    { ...WIN_DECISION, gateStatus: "unresolved" },
    {
      repoDir: "/repo",
      pullRequestNumber: 3,
      shiftStorePath,
      champion: { experimentId: "exp-3", score: 1, mergedAt: "t3" },
      gitRunFn
    }
  );
  assert.equal(result.merged, false);
  assert.equal(called, false);
});
