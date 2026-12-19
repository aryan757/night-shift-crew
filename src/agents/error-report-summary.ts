/**
 * Turns the Evaluator's grouped error report (vision/eval/error_report.py's `build_error_report`
 * output) into the plain-text summary handed to the Analyst agent as its input (see
 * `pipeline.ts`'s `errorReportSummary`). Uses the report's `by_cluster` counts specifically, so the
 * Analyst's evidence can cite real numbers instead of describing the error report in general terms
 * without any.
 */

import { isKnownClusterId } from "../clusters.js";

export interface ErrorReport {
  readonly by_cluster: Readonly<Record<string, number>>;
}

/** Builds the Analyst's error-report summary text from `report.by_cluster`. Every line names one
 * known cluster id and its error count, sorted by count descending (ties broken by cluster id, for
 * a deterministic order); a key in `by_cluster` that is not a known cluster id (data this project
 * does not expect to produce, but should never crash on) is left out rather than shown to the
 * Analyst as something it could target. Returns a one-line fallback when there is nothing to
 * report. */
export function buildErrorReportSummary(report: ErrorReport): string {
  const rows = Object.entries(report.by_cluster)
    .filter(([clusterId, count]) => isKnownClusterId(clusterId) && count > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));

  if (rows.length === 0) {
    return "No per-cluster errors recorded on the validation split.";
  }

  const lines = rows.map(([clusterId, count]) => `${clusterId}: ${count} error${count === 1 ? "" : "s"}`);
  return `Per-cluster error counts on the validation split:\n${lines.join("\n")}`;
}
