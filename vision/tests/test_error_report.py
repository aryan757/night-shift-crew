from __future__ import annotations

from eval.error_report import (
    DEFAULT_IOU_THRESHOLD,
    FALSE_POSITIVES_CLUSTER_ID,
    WRONG_CLASS_CLUSTER_ID,
    Box,
    build_error_report,
    class_scale_bucket_cluster_id,
    gt_cm2_bucket,
    iou,
    match_image,
)


def test_iou_of_identical_boxes_is_one():
    box = Box(cls=0, x_center=0.5, y_center=0.5, width=0.2, height=0.2)
    assert iou(box, box) == 1.0


def test_iou_of_disjoint_boxes_is_zero():
    a = Box(cls=0, x_center=0.1, y_center=0.1, width=0.1, height=0.1)
    b = Box(cls=0, x_center=0.9, y_center=0.9, width=0.1, height=0.1)
    assert iou(a, b) == 0.0


def test_iou_of_two_zero_area_boxes_is_zero_not_a_division_error():
    a = Box(cls=0, x_center=0.5, y_center=0.5, width=0.0, height=0.0)
    b = Box(cls=0, x_center=0.5, y_center=0.5, width=0.0, height=0.0)
    assert iou(a, b) == 0.0


def test_iou_of_partially_overlapping_boxes_is_between_zero_and_one():
    a = Box(cls=0, x_center=0.5, y_center=0.5, width=0.4, height=0.4)
    b = Box(cls=0, x_center=0.6, y_center=0.6, width=0.4, height=0.4)
    score = iou(a, b)
    assert 0.0 < score < 1.0


def test_gt_cm2_bucket_boundaries():
    assert gt_cm2_bucket(None) == "unknown"
    assert gt_cm2_bucket(0.5) == "0-1"
    assert gt_cm2_bucket(1.5) == "1-2"
    assert gt_cm2_bucket(3.0) == "2-5"
    assert gt_cm2_bucket(10.0) == "5+"


def test_match_image_a_matched_box_with_same_class_is_neither_missed_nor_wrong_class():
    gt = [Box(0, 0.5, 0.5, 0.2, 0.2)]
    pred = [Box(0, 0.5, 0.5, 0.2, 0.2)]
    missed, false_detections, wrong_class = match_image(gt, pred)
    assert missed == []
    assert false_detections == []
    assert wrong_class == []


def test_match_image_an_unmatched_gt_box_is_missed():
    gt = [Box(0, 0.5, 0.5, 0.2, 0.2)]
    pred: list[Box] = []
    missed, false_detections, wrong_class = match_image(gt, pred)
    assert missed == gt
    assert false_detections == []
    assert wrong_class == []


def test_match_image_an_unmatched_pred_box_is_a_false_detection():
    gt: list[Box] = []
    pred = [Box(1, 0.5, 0.5, 0.2, 0.2)]
    missed, false_detections, wrong_class = match_image(gt, pred)
    assert missed == []
    assert false_detections == pred
    assert wrong_class == []


def test_match_image_a_matched_box_with_a_different_class_is_wrong_class_not_missed():
    gt = [Box(0, 0.5, 0.5, 0.2, 0.2)]
    pred = [Box(1, 0.5, 0.5, 0.2, 0.2)]
    missed, false_detections, wrong_class = match_image(gt, pred)
    assert missed == []
    assert false_detections == []
    assert len(wrong_class) == 1
    assert wrong_class[0] == (gt[0], pred[0])


def test_match_image_ignores_a_candidate_pair_below_the_iou_threshold():
    # Overlapping, but not enough to count as a match: both boxes must be
    # reported as missed/false-detected, not paired.
    gt = [Box(0, 0.2, 0.2, 0.1, 0.1)]
    pred = [Box(0, 0.26, 0.26, 0.1, 0.1)]
    assert 0.0 < iou(gt[0], pred[0]) < DEFAULT_IOU_THRESHOLD

    missed, false_detections, wrong_class = match_image(gt, pred, iou_threshold=DEFAULT_IOU_THRESHOLD)
    assert missed == gt
    assert false_detections == pred
    assert wrong_class == []


def test_match_image_prefers_the_highest_iou_pairing():
    gt_a = Box(0, 0.5, 0.5, 0.2, 0.2)
    gt_b = Box(0, 0.52, 0.52, 0.2, 0.2)
    pred = Box(0, 0.5, 0.5, 0.2, 0.2)  # overlaps gt_a more than gt_b

    missed, false_detections, wrong_class = match_image([gt_a, gt_b], [pred])
    assert missed == [gt_b]
    assert false_detections == []


def test_build_error_report_groups_by_class_scale_category_and_gt_cm2_bucket():
    images = [
        {
            "img_name": "00001.bmp",
            "gt_boxes": [Box(0, 0.5, 0.5, 0.2, 0.2)],
            "pred_boxes": [],  # missed
            "scale_category": "80-120",
            "gt_cm2": 0.5,
        },
        {
            "img_name": "00002.bmp",
            "gt_boxes": [],
            "pred_boxes": [Box(1, 0.3, 0.3, 0.1, 0.1)],  # false detection
            "scale_category": "120-160",
            "gt_cm2": 3.0,
        },
        {
            "img_name": "00003.bmp",
            "gt_boxes": [Box(0, 0.5, 0.5, 0.2, 0.2)],
            "pred_boxes": [Box(1, 0.5, 0.5, 0.2, 0.2)],  # wrong class
            "scale_category": "80-120",
            "gt_cm2": None,
        },
    ]

    report = build_error_report(images)

    assert len(report["per_image"]) == 3
    assert report["per_image"][0] == {
        "img_name": "00001.bmp",
        "missed": 1,
        "false_detections": 0,
        "wrong_class": 0,
    }

    # Class 0 (the missed box's and the wrong-class gt box's class) got
    # one "missed" and one "wrong_class"; class 1 (the false detection's
    # own predicted class) got one "false_detection".
    assert report["by_class"]["0"]["missed"] == 1
    assert report["by_class"]["0"]["wrong_class"] == 1
    assert report["by_class"]["1"]["false_detection"] == 1

    assert report["by_scale_category"]["80-120"]["missed"] == 1
    assert report["by_scale_category"]["80-120"]["wrong_class"] == 1
    assert report["by_scale_category"]["120-160"]["false_detection"] == 1

    assert report["by_gt_cm2_bucket"]["0-1"]["missed"] == 1
    assert report["by_gt_cm2_bucket"]["2-5"]["false_detection"] == 1
    assert report["by_gt_cm2_bucket"]["unknown"]["wrong_class"] == 1

    # Combined per-cluster counts, keyed exactly by the Analyst's cluster ids:
    # the missed benign box at scale_category 80-120 / bucket 0-1 becomes
    # "benign_80-120_0-1"; the false detection becomes the flat
    # "false_positives" cluster; the wrong-class match (gt_cm2=None, so no
    # combined class/scale/bucket cluster applies to it anyway) becomes the
    # flat "wrong_class" cluster.
    assert report["by_cluster"] == {
        "benign_80-120_0-1": 1,
        FALSE_POSITIVES_CLUSTER_ID: 1,
        WRONG_CLASS_CLUSTER_ID: 1,
    }


def test_build_error_report_with_no_errors_reports_zero_counts_everywhere():
    images = [
        {
            "img_name": "00001.bmp",
            "gt_boxes": [Box(0, 0.5, 0.5, 0.2, 0.2)],
            "pred_boxes": [Box(0, 0.5, 0.5, 0.2, 0.2)],
            "scale_category": "80-120",
            "gt_cm2": 1.0,
        }
    ]
    report = build_error_report(images)
    assert report["per_image"][0] == {
        "img_name": "00001.bmp",
        "missed": 0,
        "false_detections": 0,
        "wrong_class": 0,
    }
    assert report["by_class"] == {}
    assert report["by_scale_category"] == {}
    assert report["by_gt_cm2_bucket"] == {}
    assert report["by_cluster"] == {}


def test_build_error_report_missing_scale_category_groups_as_unknown():
    images = [
        {
            "img_name": "00001.bmp",
            "gt_boxes": [Box(0, 0.5, 0.5, 0.2, 0.2)],
            "pred_boxes": [],
            "scale_category": None,
            "gt_cm2": None,
        }
    ]
    report = build_error_report(images)
    assert report["by_scale_category"]["unknown"]["missed"] == 1
    # scale_category unknown: no combined cluster key is created for it,
    # since "unknown" is never a valid Analyst cluster id component.
    assert report["by_cluster"] == {}


def test_class_scale_bucket_cluster_id_matches_the_analyst_clusters_naming():
    assert class_scale_bucket_cluster_id(0, "80-120", "0-1") == "benign_80-120_0-1"
    assert class_scale_bucket_cluster_id(1, "160-200", "5+") == "malignant_160-200_5+"


def test_build_error_report_combines_multiple_missed_boxes_into_the_same_cluster():
    images = [
        {
            "img_name": "a.bmp",
            "gt_boxes": [Box(1, 0.5, 0.5, 0.2, 0.2)],
            "pred_boxes": [],
            "scale_category": "40-80",
            "gt_cm2": 4.0,
        },
        {
            "img_name": "b.bmp",
            "gt_boxes": [Box(1, 0.3, 0.3, 0.1, 0.1)],
            "pred_boxes": [],
            "scale_category": "40-80",
            "gt_cm2": 4.5,
        },
    ]
    report = build_error_report(images)
    assert report["by_cluster"] == {"malignant_40-80_2-5": 2}
