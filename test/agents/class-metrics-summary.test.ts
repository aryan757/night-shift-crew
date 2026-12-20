import assert from "node:assert/strict";
import { test } from "node:test";

import { buildClassMetricsSummary } from "../../src/agents/class-metrics-summary.js";

test("buildClassMetricsSummary reports the overall score then each class's own, sorted by name", () => {
  const summary = buildClassMetricsSummary({
    overall: { map50_95: 0.5 },
    per_class: {
      malignant: { map50_95: 0.4 },
      benign: { map50_95: 0.6 }
    }
  });
  assert.equal(
    summary,
    "Overall val mAP50-95: 0.5.\nbenign: val mAP50-95 0.6.\nmalignant: val mAP50-95 0.4."
  );
});

test("buildClassMetricsSummary reports a class with no instances explicitly, never the overall value", () => {
  const summary = buildClassMetricsSummary({
    overall: { map50_95: 0.5 },
    per_class: { benign: { map50_95: null } }
  });
  assert.equal(summary, "Overall val mAP50-95: 0.5.\nbenign: no instances in this split.");
});
