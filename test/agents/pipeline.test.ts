import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { scriptedModel } from "@future-agi/omega-core/testing";

import { loadCatalogue, type CatalogueEntry } from "../../src/catalogue/experiments.js";
import { recordExperimentOutcome, recordProposedExperiment } from "../../src/checkpoint/experiment-history.js";
import { runAnalystAndPlanner } from "../../src/agents/pipeline.js";

const catalogue: CatalogueEntry[] = loadCatalogue();

let dir: string;
let historyPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-pipeline-"));
  historyPath = join(dir, "experiment-history.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function analystTurn(clusters: Array<{ clusterId: string; evidence: string }>) {
  return { content: JSON.stringify({ clusters }) };
}

function plannerTurn(proposal: Record<string, unknown>) {
  return { content: JSON.stringify(proposal) };
}

test("a valid end-to-end proposal passes through the Analyst and the Planner", async () => {
  const model = scriptedModel({
    id: "test-model",
    turns: [
      analystTurn([{ clusterId: "false_positives", evidence: "many extra boxes on small images" }]),
      plannerTurn({
        experimentId: "exp-1",
        catalogueEntryId: "imgsz",
        settings: { imgsz: 640 },
        targetClusterId: "false_positives",
        rationale: "try a bigger image size"
      })
    ]
  });

  const result = await runAnalystAndPlanner({
    model,
    errorReportSummary: "lots of false positives on small images",
    catalogueSummary: "imgsz: 512/640/768",
    catalogue,
    historyPath
  });

  assert.equal(result.analystValidation.validClusters.length, 1);
  assert.equal(result.analystValidation.rejectedClusterIds.length, 0);
  assert.equal(result.plannerValidation.ok, true);
});

test("an Analyst answer with an unknown cluster id is rejected, even though the Planner's own proposal is otherwise fine", async () => {
  const model = scriptedModel({
    id: "test-model",
    turns: [
      analystTurn([{ clusterId: "a-cluster-that-does-not-exist", evidence: "the model made this up" }]),
      plannerTurn({
        experimentId: "exp-1",
        catalogueEntryId: "imgsz",
        settings: { imgsz: 640 },
        targetClusterId: "false_positives",
        rationale: "r"
      })
    ]
  });

  const result = await runAnalystAndPlanner({
    model,
    errorReportSummary: "summary",
    catalogueSummary: "catalogue",
    catalogue,
    historyPath
  });

  assert.deepEqual(result.analystValidation.rejectedClusterIds, ["a-cluster-that-does-not-exist"]);
  assert.equal(result.analystValidation.validClusters.length, 0);
});

test("a catalogue-violating Planner proposal is rejected regardless of a confident rationale", async () => {
  const model = scriptedModel({
    id: "test-model",
    turns: [
      analystTurn([{ clusterId: "false_positives", evidence: "e" }]),
      plannerTurn({
        experimentId: "exp-1",
        catalogueEntryId: "a-catalogue-entry-that-does-not-exist",
        settings: { imgsz: 640 },
        targetClusterId: "false_positives",
        rationale: "I am extremely confident this catalogue entry exists and this is a great experiment."
      })
    ]
  });

  const result = await runAnalystAndPlanner({
    model,
    errorReportSummary: "summary",
    catalogueSummary: "catalogue",
    catalogue,
    historyPath
  });

  assert.equal(result.plannerValidation.ok, false);
  if (!result.plannerValidation.ok) assert.equal(result.plannerValidation.reason, "unknown_catalogue_entry");
});

test("a Planner proposal that exactly repeats a past experiment is rejected", async () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-0",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });

  const model = scriptedModel({
    id: "test-model",
    turns: [
      analystTurn([{ clusterId: "false_positives", evidence: "e" }]),
      plannerTurn({
        experimentId: "exp-1",
        catalogueEntryId: "imgsz",
        settings: { imgsz: 640 },
        targetClusterId: "false_positives",
        rationale: "r"
      })
    ]
  });

  const result = await runAnalystAndPlanner({
    model,
    errorReportSummary: "summary",
    catalogueSummary: "catalogue",
    catalogue,
    historyPath
  });

  assert.equal(result.plannerValidation.ok, false);
  if (!result.plannerValidation.ok) assert.equal(result.plannerValidation.reason, "repeat_experiment");
});

test("three rejected experiments against one cluster block a fourth proposal against it, while a proposal against a different cluster still passes", async () => {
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

  const exhaustedModel = scriptedModel({
    id: "test-model",
    turns: [
      analystTurn([{ clusterId: "false_positives", evidence: "e" }]),
      plannerTurn({
        experimentId: "exp-fourth",
        catalogueEntryId: "imgsz",
        settings: { imgsz: 768 },
        targetClusterId: "false_positives",
        rationale: "one more try"
      })
    ]
  });
  const exhaustedResult = await runAnalystAndPlanner({
    model: exhaustedModel,
    errorReportSummary: "summary",
    catalogueSummary: "catalogue",
    catalogue,
    historyPath
  });
  assert.equal(exhaustedResult.plannerValidation.ok, false);
  if (!exhaustedResult.plannerValidation.ok) assert.equal(exhaustedResult.plannerValidation.reason, "cluster_exhausted");

  const otherClusterModel = scriptedModel({
    id: "test-model",
    turns: [
      analystTurn([{ clusterId: "wrong_class", evidence: "e" }]),
      plannerTurn({
        experimentId: "exp-other",
        catalogueEntryId: "imgsz",
        settings: { imgsz: 768 },
        targetClusterId: "wrong_class",
        rationale: "target a different cluster"
      })
    ]
  });
  const otherClusterResult = await runAnalystAndPlanner({
    model: otherClusterModel,
    errorReportSummary: "summary",
    catalogueSummary: "catalogue",
    catalogue,
    historyPath
  });
  assert.equal(otherClusterResult.plannerValidation.ok, true);
});
