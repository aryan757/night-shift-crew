import assert from "node:assert/strict";
import { test } from "node:test";

import { buildErrorReportSummary } from "../../src/agents/error-report-summary.js";

test("buildErrorReportSummary lists each known cluster's real count, sorted by count descending", () => {
  const summary = buildErrorReportSummary({
    by_cluster: {
      "benign_80-120_0-1": 3,
      false_positives: 7,
      wrong_class: 1
    }
  });

  const lines = summary.split("\n").slice(1); // drop the header line
  assert.deepEqual(lines, ["false_positives: 7 errors", "benign_80-120_0-1: 3 errors", "wrong_class: 1 error"]);
});

test("buildErrorReportSummary breaks a count tie by cluster id for a deterministic order", () => {
  const summary = buildErrorReportSummary({
    by_cluster: { wrong_class: 2, false_positives: 2 }
  });
  const lines = summary.split("\n").slice(1);
  assert.deepEqual(lines, ["false_positives: 2 errors", "wrong_class: 2 errors"]);
});

test("buildErrorReportSummary drops a count of zero and an unknown cluster id", () => {
  const summary = buildErrorReportSummary({
    by_cluster: { wrong_class: 0, "not-a-real-cluster": 5, false_positives: 4 }
  });
  const lines = summary.split("\n").slice(1);
  assert.deepEqual(lines, ["false_positives: 4 errors"]);
});

test("buildErrorReportSummary returns a plain fallback line when there is nothing to report", () => {
  assert.equal(
    buildErrorReportSummary({ by_cluster: {} }),
    "No per-cluster errors recorded on the validation split."
  );
});

test("buildErrorReportSummary uses singular wording for a count of exactly one", () => {
  const summary = buildErrorReportSummary({ by_cluster: { wrong_class: 1 } });
  assert.ok(summary.includes("wrong_class: 1 error\n") || summary.endsWith("wrong_class: 1 error"));
});
