/**
 * The fixed, named failure-cluster ids the Analyst may report and the Planner may target.
 *
 * Built from Milestone 4's error report groupings (vision/eval/error_report.py): class x
 * scale_category x gt(cm2) bucket, plus two cross-cutting clusters that aren't tied to one class's
 * ground truth. `scale_category` and the gt(cm2) buckets mirror the real BUSI-WHU data and
 * error_report.py's own bucket labels, so a cluster id the Analyst reports lines up with a real
 * grouping the Evaluator can actually produce. This list is the only source of truth for cluster
 * identity: the Analyst's structured output schema restricts `clusterId` to it, and any other value
 * is rejected by code (see `agents/analyst.ts`), regardless of what the model's text says.
 */

/** The two detector classes, named as error_report.py's CLASS_NAMES does. */
const CLUSTER_CLASS_NAMES = ["benign", "malignant"] as const;

/** scale_category values seen in the real Patient_infos_BUSI-WHU.xlsx (Milestone 3's inspection). */
const CLUSTER_SCALE_CATEGORIES = ["40-80", "80-120", "120-160", "160-200"] as const;

/** gt(cm2) buckets, matching vision/eval/error_report.py's own _GT_CM2_BUCKET_LABELS (its "unknown"
 * fallback for a missing value is deliberately left out here: it is not a reportable cluster). */
const CLUSTER_GT_CM2_BUCKETS = ["0-1", "1-2", "2-5", "5+"] as const;

function buildClassScaleBucketClusterIds(): string[] {
  const ids: string[] = [];
  for (const className of CLUSTER_CLASS_NAMES) {
    for (const scaleCategory of CLUSTER_SCALE_CATEGORIES) {
      for (const bucket of CLUSTER_GT_CM2_BUCKETS) {
        ids.push(`${className}_${scaleCategory}_${bucket}`);
      }
    }
  }
  return ids;
}

/** Cross-cutting clusters not tied to one class's own ground-truth size: a false detection has no
 * ground-truth box to bucket by size, and a wrong-class match's error is the class confusion itself,
 * not where it falls on the size/scale grid. */
const CROSS_CUTTING_CLUSTER_IDS = ["false_positives", "wrong_class"] as const;

/** Every valid cluster id, in a stable order: class x scale_category x gt(cm2) bucket combinations
 * first, then the two cross-cutting clusters. */
export const CLUSTER_IDS: readonly string[] = Object.freeze([
  ...buildClassScaleBucketClusterIds(),
  ...CROSS_CUTTING_CLUSTER_IDS
]);

const CLUSTER_ID_SET: ReadonlySet<string> = new Set(CLUSTER_IDS);

export function isKnownClusterId(value: unknown): value is string {
  return typeof value === "string" && CLUSTER_ID_SET.has(value);
}
