import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { loadCatalogue, type CatalogueEntry } from "../../src/catalogue/experiments.js";
import { recordExperimentOutcome, recordProposedExperiment } from "../../src/checkpoint/experiment-history.js";
import {
  PlannerOutputParseError,
  buildPlannerAgent,
  parsePlannerContent,
  validatePlannerProposal
} from "../../src/agents/planner.js";

const catalogue: CatalogueEntry[] = loadCatalogue();

let dir: string;
let historyPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-planner-"));
  historyPath = join(dir, "experiment-history.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("buildPlannerAgent names the agent 'planner' and carries the given model id", () => {
  const agentDef = buildPlannerAgent("test-model");
  assert.equal(agentDef.spec.id, "planner");
  assert.equal(agentDef.spec.model, "test-model");
});

test("parsePlannerContent parses valid JSON and throws PlannerOutputParseError on invalid JSON", () => {
  assert.deepEqual(parsePlannerContent('{"a":1}'), { a: 1 });
  assert.throws(() => parsePlannerContent("not json"), PlannerOutputParseError);
});

function validProposal(overrides: Record<string, unknown> = {}) {
  return {
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "try a bigger image size",
    ...overrides
  };
}

test("validatePlannerProposal accepts a well-formed, in-range, novel, non-exhausted proposal", () => {
  const result = validatePlannerProposal(validProposal(), { catalogue, historyPath });
  assert.equal(result.ok, true);
});

test("validatePlannerProposal rejects a malformed reply (missing fields)", () => {
  const result = validatePlannerProposal({ experimentId: "exp-1" }, { catalogue, historyPath });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "malformed_proposal");
});

test("validatePlannerProposal rejects an unknown catalogue entry, regardless of a convincing rationale", () => {
  const result = validatePlannerProposal(
    validProposal({
      catalogueEntryId: "not-a-real-catalogue-entry",
      settings: {},
      rationale: "This is definitely in the catalogue, trust me, I am very confident."
    }),
    { catalogue, historyPath }
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "unknown_catalogue_entry");
});

test("validatePlannerProposal rejects a setting value outside the catalogue entry's allowed range", () => {
  const result = validatePlannerProposal(
    validProposal({ catalogueEntryId: "imgsz", settings: { imgsz: 1234 } }),
    { catalogue, historyPath }
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "invalid_settings");
});

test("validatePlannerProposal rejects a settings object missing a declared setting", () => {
  const result = validatePlannerProposal(
    validProposal({ catalogueEntryId: "augment_geometry", settings: { scale: 0.5 } }),
    { catalogue, historyPath }
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "invalid_settings");
});

test("validatePlannerProposal rejects an unknown target cluster id", () => {
  const result = validatePlannerProposal(
    validProposal({ targetClusterId: "not-a-real-cluster" }),
    { catalogue, historyPath }
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "unknown_cluster");
});

test("validatePlannerProposal rejects an exact repeat of a past experiment", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-0",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });

  const result = validatePlannerProposal(validProposal({ experimentId: "exp-1" }), { catalogue, historyPath });
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "repeat_experiment");
});

test("validatePlannerProposal allows a different settings value for the same catalogue entry", () => {
  recordProposedExperiment(historyPath, {
    experimentId: "exp-0",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "r"
  });

  const result = validatePlannerProposal(
    validProposal({ experimentId: "exp-1", settings: { imgsz: 768 } }),
    { catalogue, historyPath }
  );
  assert.equal(result.ok, true);
});

test("three rejected experiments against one cluster block a fourth against that same cluster", () => {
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

  const result = validatePlannerProposal(
    validProposal({ experimentId: "exp-fourth", settings: { imgsz: 768 } }),
    { catalogue, historyPath }
  );
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.reason, "cluster_exhausted");
});

test("a proposal against a different cluster still passes while one cluster is exhausted", () => {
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

  const result = validatePlannerProposal(
    validProposal({ experimentId: "exp-other-cluster", settings: { imgsz: 768 }, targetClusterId: "wrong_class" }),
    { catalogue, historyPath }
  );
  assert.equal(result.ok, true);
});
