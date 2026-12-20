import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  isClusterExhausted,
  isRepeatExperiment,
  readExperimentHistory,
  readExperimentWorktree,
  recordExperimentError,
  recordExperimentOutcome,
  recordExperimentWorktreePath,
  recordProposedExperiment
} from "../../src/checkpoint/experiment-history.js";

let dir: string;
let historyPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-experiment-history-"));
  historyPath = join(dir, "experiment-history.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("readExperimentHistory on a missing file is an empty list", () => {
  assert.deepEqual(readExperimentHistory(historyPath), []);
});

test("recordProposedExperiment appends a pending entry and persists it", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "try bigger images"
  });

  const history = readExperimentHistory(historyPath);
  assert.equal(history.length, 1);
  assert.equal(history[0]!.experimentId, "exp-1");
  assert.equal(history[0]!.outcome, "pending");
  assert.ok(history[0]!.proposedAt.length > 0);
});

test("recordExperimentOutcome updates an existing entry's outcome in place", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });
  recordExperimentOutcome(historyPath, "exp-1", "rejected");

  const history = readExperimentHistory(historyPath);
  assert.equal(history[0]!.outcome, "rejected");
});

test("recordExperimentOutcome throws for an experimentId not in the history", () => {
  assert.throws(() => recordExperimentOutcome(historyPath, "missing", "accepted"), /No experiment history entry/);
});

test("recordExperimentOutcome writes a note only when one is given, leaving an existing note untouched otherwise", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });
  recordExperimentOutcome(historyPath, "exp-1", "rejected", "fallback: no Tirion");
  assert.equal(readExperimentHistory(historyPath)[0]!.note, "fallback: no Tirion");

  recordExperimentOutcome(historyPath, "exp-1", "accepted");
  assert.equal(readExperimentHistory(historyPath)[0]!.note, "fallback: no Tirion", "an omitted note leaves the existing one in place");
});

test("recordExperimentError updates an existing entry's outcome and note", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });
  recordExperimentError(historyPath, "exp-1", "boom");

  const history = readExperimentHistory(historyPath);
  assert.equal(history.length, 1);
  assert.equal(history[0]!.outcome, "rejected");
  assert.equal(history[0]!.note, "error: boom");
  assert.equal(history[0]!.catalogueEntryId, "imgsz", "the rest of the entry is left untouched");
});

test("recordExperimentError creates a minimal placeholder entry when none exists yet, never throwing", () => {
  const entry = recordExperimentError(historyPath, "exp-never-proposed", "boom before any proposal");

  assert.equal(entry.experimentId, "exp-never-proposed");
  assert.equal(entry.outcome, "rejected");
  assert.equal(entry.note, "error: boom before any proposal");

  const history = readExperimentHistory(historyPath);
  assert.equal(history.length, 1);
  assert.equal(history[0]!.experimentId, "exp-never-proposed");
});

test("recordExperimentWorktreePath and readExperimentWorktree round-trip the path and mode", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });

  assert.equal(readExperimentWorktree(historyPath, "exp-1"), undefined, "nothing recorded yet");

  recordExperimentWorktreePath(historyPath, "exp-1", "/tmp/some/worktree", "tirion");
  assert.deepEqual(readExperimentWorktree(historyPath, "exp-1"), {
    worktreePath: "/tmp/some/worktree",
    worktreeMode: "tirion"
  });

  // A retry overwrites it rather than appending a second record.
  recordExperimentWorktreePath(historyPath, "exp-1", "/tmp/some/other-worktree", "fallback");
  assert.deepEqual(readExperimentWorktree(historyPath, "exp-1"), {
    worktreePath: "/tmp/some/other-worktree",
    worktreeMode: "fallback"
  });
});

test("recordExperimentWorktreePath throws for an experimentId not in the history", () => {
  assert.throws(
    () => recordExperimentWorktreePath(historyPath, "missing", "/tmp/x", "tirion"),
    /No experiment history entry/
  );
});

test("readExperimentWorktree returns undefined for an unknown experimentId", () => {
  assert.equal(readExperimentWorktree(historyPath, "missing"), undefined);
});

test("isRepeatExperiment is true for an exact catalogueEntryId+settings match, regardless of outcome", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });
  recordExperimentOutcome(historyPath, "exp-1", "accepted");

  assert.equal(isRepeatExperiment(historyPath, "imgsz", { imgsz: 640 }), true);
  assert.equal(isRepeatExperiment(historyPath, "imgsz", { imgsz: 768 }), false);
  assert.equal(isRepeatExperiment(historyPath, "augment_flip", { fliplr: 0.5 }), false);
});

test("isRepeatExperiment ignores key order", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-1",
    catalogueEntryId: "augment_geometry",
    settings: { scale: 0.5, degrees: 10 },
    targetClusterId: "false_positives",
    rationale: "r"
  });
  assert.equal(isRepeatExperiment(historyPath, "augment_geometry", { degrees: 10, scale: 0.5 }), true);
});

test("isClusterExhausted is false with fewer than 3 experiments against the cluster", () => {
  for (let i = 0; i < 2; i += 1) {
    const id = `exp-${i}`;
    recordProposedExperiment(historyPath, {
      experimentId: id,
      catalogueEntryId: "imgsz",
      settings: { imgsz: 640 + i },
      targetClusterId: "false_positives",
      rationale: "r"
    });
    recordExperimentOutcome(historyPath, id, "rejected");
  }
  assert.equal(isClusterExhausted(historyPath, "false_positives"), false);
});

test("isClusterExhausted is true once the most recent 3 for a cluster are all rejected", () => {
  for (let i = 0; i < 3; i += 1) {
    const id = `exp-${i}`;
    recordProposedExperiment(historyPath, {
      experimentId: id,
      catalogueEntryId: "imgsz",
      settings: { imgsz: 512 + i * 64 },
      targetClusterId: "false_positives",
      rationale: "r"
    });
    recordExperimentOutcome(historyPath, id, "rejected");
  }
  assert.equal(isClusterExhausted(historyPath, "false_positives"), true);
});

test("isClusterExhausted is false when one of the most recent 3 was accepted", () => {
  const outcomes: Array<"rejected" | "accepted"> = ["rejected", "accepted", "rejected"];
  outcomes.forEach((outcome, i) => {
    const id = `exp-${i}`;
    recordProposedExperiment(historyPath, {
      experimentId: id,
      catalogueEntryId: "imgsz",
      settings: { imgsz: 512 + i * 64 },
      targetClusterId: "false_positives",
      rationale: "r"
    });
    recordExperimentOutcome(historyPath, id, outcome);
  });
  assert.equal(isClusterExhausted(historyPath, "false_positives"), false);
});

test("isClusterExhausted only looks at the most recent 3 for a cluster, ignoring older rejects behind an accept", () => {
  const outcomes: Array<"rejected" | "accepted"> = ["rejected", "accepted", "rejected", "rejected", "rejected"];
  outcomes.forEach((outcome, i) => {
    const id = `exp-${i}`;
    recordProposedExperiment(historyPath, {
      experimentId: id,
      catalogueEntryId: "imgsz",
      settings: { imgsz: 512 + i * 64 },
      targetClusterId: "false_positives",
      rationale: "r"
    });
    recordExperimentOutcome(historyPath, id, outcome);
  });
  // The most recent 3 (indices 2,3,4) are all rejected, even though index 1 was accepted further back.
  assert.equal(isClusterExhausted(historyPath, "false_positives"), true);
});

test("isClusterExhausted does not mix experiments across different clusters", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-a",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });
  recordExperimentOutcome(historyPath, "exp-a", "rejected");
  for (let i = 0; i < 2; i += 1) {
    const id = `exp-b-${i}`;
    recordProposedExperiment(historyPath, {
      experimentId: id,
      catalogueEntryId: "imgsz",
      settings: { imgsz: 512 + i },
      targetClusterId: "wrong_class",
      rationale: "r"
    });
    recordExperimentOutcome(historyPath, id, "rejected");
  }
  // "false_positives" only has 1 experiment and "wrong_class" only has 2: neither cluster is
  // exhausted, even though 3 rejected experiments exist in total across both.
  assert.equal(isClusterExhausted(historyPath, "false_positives"), false);
  assert.equal(isClusterExhausted(historyPath, "wrong_class"), false);
});
