/**
 * Builds the Analyst's error-report input text from `eval.evaluate`'s own real output (overall and
 * per-class val mAP50-95), the only grouped signal this project's real per-night evaluator run
 * currently produces. `agents/error-report-summary.ts`'s `buildErrorReportSummary` (full per-image
 * cluster counts from `vision/eval/error_report.py`) stays the richer input this project's Analyst
 * schema anticipates, but no real per-night CLI currently wires a model's predictions back through
 * `build_error_report` -- only the manual Milestone 7 smoke test touches real inference at all. The
 * shift orchestrator (`shift/orchestrator.ts`) uses this coarser, but genuinely real, summary
 * instead until that wiring exists.
 */

export interface EvalPerClassMetric {
  readonly map50_95: number | null;
}

export interface EvalMetricsSummary {
  readonly overall: { readonly map50_95: number };
  readonly per_class: Readonly<Record<string, EvalPerClassMetric>>;
}

/** Formats `metrics` (one `eval.evaluate --split val` result) as plain text: the overall val
 * mAP50-95, then each class's own, sorted by class name for a deterministic order. A class with no
 * ground-truth instances in this split (`map50_95: null`) is reported as "no instances", never
 * silently dropped or substituted with the overall value (see `vision/eval/evaluate.py`'s own
 * docstring on why that substitution is a real bug this project avoids). */
export function buildClassMetricsSummary(metrics: EvalMetricsSummary): string {
  const lines = [`Overall val mAP50-95: ${metrics.overall.map50_95}.`];
  for (const [className, metric] of Object.entries(metrics.per_class).sort(([a], [b]) => a.localeCompare(b))) {
    const scoreText = metric.map50_95 === null ? "no instances in this split" : `val mAP50-95 ${metric.map50_95}`;
    lines.push(`${className}: ${scoreText}.`);
  }
  return lines.join("\n");
}
