import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCatalogueSummary } from "../../src/agents/catalogue-summary.js";
import { loadCatalogue } from "../../src/catalogue/experiments.js";

test("buildCatalogueSummary returns a fixed message for an empty catalogue", () => {
  assert.equal(buildCatalogueSummary([]), "No catalogue entries are available.");
});

test("buildCatalogueSummary names each entry's id, description and every setting's range", () => {
  const summary = buildCatalogueSummary([
    {
      id: "imgsz",
      description: "Try a different training image size.",
      settings: { imgsz: { type: "enum", values: [512, 640, 768] } }
    },
    {
      id: "augment_flip",
      description: "Horizontal-flip augmentation probability.",
      settings: { fliplr: { type: "number", min: 0, max: 1 } }
    }
  ]);
  const lines = summary.split("\n");
  assert.equal(lines.length, 2);
  assert.match(lines[0]!, /^- imgsz: Try a different training image size\. Settings: imgsz \(one of \[512,640,768\]\)\.$/);
  assert.match(lines[1]!, /^- augment_flip: Horizontal-flip augmentation probability\. Settings: fliplr \(number in \[0, 1\]\)\.$/);
});

test("buildCatalogueSummary covers every real catalogue entry without throwing", () => {
  const summary = buildCatalogueSummary(loadCatalogue());
  assert.ok(summary.length > 0);
  assert.equal(summary.split("\n").length, loadCatalogue().length);
});
