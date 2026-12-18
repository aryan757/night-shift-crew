from __future__ import annotations

import numpy as np
import pytest

from conftest import make_region_mask, save_bmp
from dataprep.masks_to_boxes import (
    MIN_REGION_AREA_PX,
    boxes_from_mask,
    boxes_from_mask_file,
    load_mask_array,
)


def test_a_qualifying_region_yields_exactly_one_box_with_correct_geometry():
    # 10x10 = 100px region, rows 5-14 and cols 5-14 of a 20x20 canvas.
    mask = make_region_mask(20, 20, [(5, 5, 14, 14)])
    assert mask.sum() // 255 == 100

    boxes = boxes_from_mask(mask, cls=1)
    assert len(boxes) == 1
    box = boxes[0]
    assert box.cls == 1
    assert box.x_center == pytest.approx(0.5)
    assert box.y_center == pytest.approx(0.5)
    assert box.width == pytest.approx(0.5)
    assert box.height == pytest.approx(0.5)


def test_a_region_under_the_area_threshold_is_dropped():
    # 5x5 = 25px, under MIN_REGION_AREA_PX (50).
    mask = make_region_mask(20, 20, [(0, 0, 4, 4)])
    assert 5 * 5 < MIN_REGION_AREA_PX

    boxes = boxes_from_mask(mask, cls=0)
    assert boxes == []


def test_two_separate_qualifying_regions_yield_two_boxes():
    mask = make_region_mask(20, 20, [(0, 0, 9, 9), (10, 10, 19, 19)])
    boxes = boxes_from_mask(mask, cls=0)
    assert len(boxes) == 2
    assert all(box.cls == 0 for box in boxes)
    # Boxes are far apart; no overlap in centers.
    centers = sorted((box.x_center, box.y_center) for box in boxes)
    assert centers[0] != centers[1]


def test_a_thin_l_shaped_region_under_the_area_threshold_is_dropped_despite_a_large_bounding_box():
    # An L-shape: a 10px vertical arm and a 10px horizontal arm sharing one
    # corner pixel, giving 19 true pixels inside a 10x10=100px bounding
    # box. Proves min_area counts the region's own pixels, not its bbox
    # area: a bbox-area check would wrongly keep this region.
    mask = np.zeros((20, 20), dtype=np.uint8)
    mask[0:10, 0] = 255  # vertical arm, rows 0-9, col 0
    mask[9, 0:10] = 255  # horizontal arm, row 9, cols 0-9 (shares (9, 0))
    true_pixels = int((mask > 0).sum())
    assert true_pixels == 19
    assert true_pixels < MIN_REGION_AREA_PX
    bbox_area = 10 * 10
    assert bbox_area > MIN_REGION_AREA_PX  # the bbox alone would wrongly pass

    boxes = boxes_from_mask(mask, cls=0)
    assert boxes == []


def test_region_count_matches_the_real_datasets_documented_shape():
    # 909 real masks have exactly 1 qualifying region, 18 have 2-3: a
    # single-region and a 3-region mask both convert cleanly.
    single = make_region_mask(30, 30, [(5, 5, 14, 14)])
    assert len(boxes_from_mask(single, cls=0)) == 1

    triple = make_region_mask(
        40, 40, [(0, 0, 9, 9), (15, 15, 24, 24), (30, 30, 39, 39)]
    )
    assert len(boxes_from_mask(triple, cls=1)) == 3


def test_an_all_background_mask_yields_no_boxes():
    mask = np.zeros((20, 20), dtype=np.uint8)
    assert boxes_from_mask(mask, cls=0) == []


def test_non_2d_mask_raises_value_error():
    with pytest.raises(ValueError, match="2D"):
        boxes_from_mask(np.zeros((2, 2, 2)), cls=0)


def test_boxes_from_mask_file_round_trips_through_a_real_bmp(tmp_path):
    mask = make_region_mask(20, 20, [(5, 5, 14, 14)])
    path = tmp_path / "00001_anno.bmp"
    save_bmp(path, mask)

    assert load_mask_array(path).sum() == 100  # boolean array, 1 per true pixel
    boxes = boxes_from_mask_file(path, cls=1)
    assert len(boxes) == 1
    assert boxes[0].cls == 1
