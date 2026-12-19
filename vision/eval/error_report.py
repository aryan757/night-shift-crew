"""Builds a per-image error report: missed tumours (false negatives),
false detections (false positives) and wrong-class matches, grouped by
class, scale_category and gt cm2 (both read from the patient-info
workbook, per image).
"""

from __future__ import annotations

from dataclasses import dataclass

from common.classes import CLASS_NAMES

DEFAULT_IOU_THRESHOLD = 0.5

# The two cross-cutting cluster ids a combined count can land in, matching
# src/clusters.ts's own CROSS_CUTTING_CLUSTER_IDS exactly: a false detection
# has no ground-truth class to combine with, and a wrong-class match's error
# is the class confusion itself, not its size or scale.
FALSE_POSITIVES_CLUSTER_ID = "false_positives"
WRONG_CLASS_CLUSTER_ID = "wrong_class"

# Approximate breast-tumour area buckets (cm^2), for grouping only; not
# a clinical judgement, and not used for anything but this report.
_GT_CM2_BUCKET_BOUNDARIES = (1.0, 2.0, 5.0)
_GT_CM2_BUCKET_LABELS = ("0-1", "1-2", "2-5", "5+")


@dataclass(frozen=True)
class Box:
    """A detection or ground-truth box, in the same normalized YOLO
    coordinates dataprep.masks_to_boxes.YoloBox uses: x_center, y_center,
    width and height each in [0, 1].
    """

    cls: int
    x_center: float
    y_center: float
    width: float
    height: float


def gt_cm2_bucket(value: float | None) -> str:
    """The display bucket for one image's gt(cm2) value, or "unknown"."""
    if value is None:
        return "unknown"
    for boundary, label in zip(_GT_CM2_BUCKET_BOUNDARIES, _GT_CM2_BUCKET_LABELS):
        if value < boundary:
            return label
    return _GT_CM2_BUCKET_LABELS[-1]


def class_scale_bucket_cluster_id(cls: int, scale_category: str, cm2_bucket: str) -> str:
    """The combined cluster id for a given class, scale_category and gt(cm2)
    bucket, in exactly the form src/clusters.ts's CLUSTER_IDS builds:
    "<class_name>_<scale_category>_<bucket>". A "unknown" scale_category or
    gt(cm2) bucket (the Analyst's cluster list has no "unknown" entries, by
    design) is not a combined cluster: callers skip it rather than invent an
    id that could never be a valid cluster id.
    """
    class_name = CLASS_NAMES.get(cls, str(cls))
    return f"{class_name}_{scale_category}_{cm2_bucket}"


def _to_corners(box: Box) -> tuple[float, float, float, float]:
    half_w, half_h = box.width / 2, box.height / 2
    return (
        box.x_center - half_w,
        box.y_center - half_h,
        box.x_center + half_w,
        box.y_center + half_h,
    )


def iou(box_a: Box, box_b: Box) -> float:
    """Intersection-over-union of two normalized boxes, ignoring class."""
    ax1, ay1, ax2, ay2 = _to_corners(box_a)
    bx1, by1, bx2, by2 = _to_corners(box_b)

    inter_x1, inter_y1 = max(ax1, bx1), max(ay1, by1)
    inter_x2, inter_y2 = min(ax2, bx2), min(ay2, by2)
    inter_w, inter_h = max(0.0, inter_x2 - inter_x1), max(0.0, inter_y2 - inter_y1)
    inter_area = inter_w * inter_h

    area_a = max(0.0, ax2 - ax1) * max(0.0, ay2 - ay1)
    area_b = max(0.0, bx2 - bx1) * max(0.0, by2 - by1)
    union_area = area_a + area_b - inter_area
    if union_area <= 0:
        return 0.0
    return inter_area / union_area


def match_image(
    gt_boxes: list[Box],
    pred_boxes: list[Box],
    iou_threshold: float = DEFAULT_IOU_THRESHOLD,
) -> tuple[list[Box], list[Box], list[tuple[Box, Box]]]:
    """Greedily matches predicted boxes to ground-truth boxes by IoU,
    independent of class, highest-IoU pairs first.

    Returns (missed, false_detections, wrong_class): unmatched gt boxes,
    unmatched predicted boxes, and (gt, pred) pairs whose locations
    matched but whose classes differ.
    """
    candidates = []
    for gt_index, gt_box in enumerate(gt_boxes):
        for pred_index, pred_box in enumerate(pred_boxes):
            score = iou(gt_box, pred_box)
            if score >= iou_threshold:
                candidates.append((score, gt_index, pred_index))
    candidates.sort(key=lambda item: item[0], reverse=True)

    matched_gt: set[int] = set()
    matched_pred: set[int] = set()
    wrong_class: list[tuple[Box, Box]] = []
    for _score, gt_index, pred_index in candidates:
        if gt_index in matched_gt or pred_index in matched_pred:
            continue
        matched_gt.add(gt_index)
        matched_pred.add(pred_index)
        gt_box, pred_box = gt_boxes[gt_index], pred_boxes[pred_index]
        if gt_box.cls != pred_box.cls:
            wrong_class.append((gt_box, pred_box))

    missed = [box for index, box in enumerate(gt_boxes) if index not in matched_gt]
    false_detections = [
        box for index, box in enumerate(pred_boxes) if index not in matched_pred
    ]
    return missed, false_detections, wrong_class


def build_error_report(
    images: list[dict],
    iou_threshold: float = DEFAULT_IOU_THRESHOLD,
) -> dict:
    """Builds the grouped error report from a list of per-image records.

    Each `images` entry is a dict with:
      - "img_name": str
      - "gt_boxes": list[Box]
      - "pred_boxes": list[Box]
      - "scale_category": str | None (from the patient-info workbook)
      - "gt_cm2": float | None (from the patient-info workbook)

    Returns a dict with per-image outcomes, three grouped summaries
    (by class, by scale_category, by gt_cm2 bucket), each counting
    "missed", "false_detection" and "wrong_class" occurrences, and
    `by_cluster`: combined counts keyed exactly by the Analyst's own
    cluster ids (src/clusters.ts's CLUSTER_IDS) -- "<class>_<scale_
    category>_<gt_cm2_bucket>" for a missed tumour (the only error kind
    tied to one ground-truth class/scale/size combination), plus flat
    "false_positives" and "wrong_class" counts for the two cross-cutting
    clusters. A missed or wrong-class count is grouped (in by_class/
    by_scale_category/by_gt_cm2_bucket) under the ground-truth box's own
    class; a false-detection count is grouped under the predicted box's
    own class, since it has no ground-truth class to use. `by_cluster`
    never has an "unknown"-scale_category or "unknown"-bucket key: the
    Analyst's cluster list has no such entries, so a missed tumour on an
    image with no recorded scale_category or gt(cm2) contributes to
    by_class/by_scale_category/by_gt_cm2_bucket as usual but to no
    by_cluster key at all.
    """
    by_class: dict[str, dict[str, int]] = {}
    by_scale_category: dict[str, dict[str, int]] = {}
    by_gt_cm2_bucket: dict[str, dict[str, int]] = {}
    by_cluster: dict[str, int] = {}
    per_image: list[dict] = []

    def _bump(table: dict[str, dict[str, int]], key: str, kind: str, count: int = 1) -> None:
        bucket = table.setdefault(str(key), {"missed": 0, "false_detection": 0, "wrong_class": 0})
        bucket[kind] += count

    def _bump_cluster(cluster_id: str, count: int = 1) -> None:
        by_cluster[cluster_id] = by_cluster.get(cluster_id, 0) + count

    for entry in images:
        missed, false_detections, wrong_class = match_image(
            entry["gt_boxes"], entry["pred_boxes"], iou_threshold
        )
        scale_category = entry.get("scale_category") or "unknown"
        cm2_bucket = gt_cm2_bucket(entry.get("gt_cm2"))

        for gt_box in missed:
            _bump(by_class, gt_box.cls, "missed")
            _bump(by_scale_category, scale_category, "missed")
            _bump(by_gt_cm2_bucket, cm2_bucket, "missed")
            if scale_category != "unknown" and cm2_bucket != "unknown":
                _bump_cluster(class_scale_bucket_cluster_id(gt_box.cls, scale_category, cm2_bucket))

        for pred_box in false_detections:
            _bump(by_class, pred_box.cls, "false_detection")
            _bump(by_scale_category, scale_category, "false_detection")
            _bump(by_gt_cm2_bucket, cm2_bucket, "false_detection")
            _bump_cluster(FALSE_POSITIVES_CLUSTER_ID)

        for gt_box, _pred_box in wrong_class:
            _bump(by_class, gt_box.cls, "wrong_class")
            _bump(by_scale_category, scale_category, "wrong_class")
            _bump(by_gt_cm2_bucket, cm2_bucket, "wrong_class")
            _bump_cluster(WRONG_CLASS_CLUSTER_ID)

        per_image.append(
            {
                "img_name": entry["img_name"],
                "missed": len(missed),
                "false_detections": len(false_detections),
                "wrong_class": len(wrong_class),
            }
        )

    return {
        "per_image": per_image,
        "by_class": by_class,
        "by_scale_category": by_scale_category,
        "by_gt_cm2_bucket": by_gt_cm2_bucket,
        "by_cluster": by_cluster,
    }
