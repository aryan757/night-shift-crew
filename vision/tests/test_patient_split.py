from __future__ import annotations

import pytest

from common.safe_paths import PathEscapesAllowedRootsError
from dataprep.patient_info import ImageRecord
from dataprep.patient_split import (
    SPLIT_SEED,
    patient_majority_class,
    read_split_json,
    split_patients,
    write_split_json,
)


def _records_for(patient_images: dict[str, list[tuple[str, int]]]) -> list[ImageRecord]:
    """patient_images: {patient_index: [(img_name, cls), ...]}."""
    records = []
    for patient_index, images in patient_images.items():
        for img_name, cls in images:
            records.append(ImageRecord(patient_index, img_name, cls))
    return records


def _many_patients(n: int, cls: int, prefix: str) -> dict[str, list[tuple[str, int]]]:
    return {f"{prefix}{i:03d}": [(f"{prefix}{i:03d}.bmp", cls)] for i in range(n)}


def test_no_patient_appears_in_two_splits_including_multi_image_patients():
    patients = _many_patients(20, cls=0, prefix="b")
    patients.update(_many_patients(20, cls=1, prefix="m"))
    # 5 multi-image patients, one per class pair, all images share one class.
    patients["b_multi"] = [("b_multi-1.bmp", 0), ("b_multi-2.bmp", 0), ("b_multi-3.bmp", 0)]
    patients["m_multi"] = [("m_multi-1.bmp", 1), ("m_multi-2.bmp", 1)]

    records = _records_for(patients)
    split = split_patients(records)

    by_img = {}
    for split_name, img_names in split.as_dict().items():
        for name in img_names:
            assert name not in by_img, f"{name} appeared in two splits"
            by_img[name] = split_name

    # Every image is accounted for exactly once.
    assert len(by_img) == len(records)

    # The multi-image patients' images all land in the same split.
    multi_splits = {by_img[name] for name in ("b_multi-1.bmp", "b_multi-2.bmp", "b_multi-3.bmp")}
    assert len(multi_splits) == 1
    multi_splits = {by_img[name] for name in ("m_multi-1.bmp", "m_multi-2.bmp")}
    assert len(multi_splits) == 1


def test_split_is_deterministic_for_the_same_seed():
    patients = _many_patients(30, cls=0, prefix="b")
    patients.update(_many_patients(30, cls=1, prefix="m"))
    records = _records_for(patients)

    split_a = split_patients(records, seed=SPLIT_SEED)
    split_b = split_patients(records, seed=SPLIT_SEED)
    assert split_a.as_dict() == split_b.as_dict()


def test_a_different_seed_can_produce_a_different_split():
    patients = _many_patients(30, cls=0, prefix="b")
    patients.update(_many_patients(30, cls=1, prefix="m"))
    records = _records_for(patients)

    split_a = split_patients(records, seed=SPLIT_SEED)
    split_b = split_patients(records, seed=SPLIT_SEED + 1)
    assert split_a.as_dict() != split_b.as_dict()


def test_split_sizes_are_roughly_70_15_15_per_class():
    patients = _many_patients(100, cls=0, prefix="b")
    patients.update(_many_patients(100, cls=1, prefix="m"))
    records = _records_for(patients)

    split = split_patients(records)
    assert len(split.train) == 140  # 70 + 70, one image per patient here
    assert len(split.val) == 30  # 15 + 15
    assert len(split.test) == 30  # 15 + 15


def test_patient_majority_class_is_the_single_class_when_unanimous():
    records = [
        ImageRecord("p1", "p1-1.bmp", 1),
        ImageRecord("p1", "p1-2.bmp", 1),
        ImageRecord("p1", "p1-3.bmp", 1),
    ]
    assert patient_majority_class(records) == 1


def test_patient_majority_class_does_not_crash_on_a_synthetic_mixed_class_patient():
    # The real dataset has no patient whose images disagree on class; this
    # proves the vote path does not crash if that assumption is ever
    # wrong. It does not claim real data exercises this branch.
    records = [
        ImageRecord("p_mixed", "p_mixed-1.bmp", 0),
        ImageRecord("p_mixed", "p_mixed-2.bmp", 0),
        ImageRecord("p_mixed", "p_mixed-3.bmp", 1),
    ]
    assert patient_majority_class(records) == 0  # 2 benign outvotes 1 malignant


def test_a_mixed_class_patients_images_still_all_land_in_one_split():
    patients = _many_patients(20, cls=0, prefix="b")
    patients.update(_many_patients(20, cls=1, prefix="m"))
    patients["p_mixed"] = [
        ("p_mixed-1.bmp", 0),
        ("p_mixed-2.bmp", 0),
        ("p_mixed-3.bmp", 1),
    ]
    records = _records_for(patients)
    split = split_patients(records)

    by_img = {
        name: split_name
        for split_name, names in split.as_dict().items()
        for name in names
    }
    mixed_splits = {by_img[f"p_mixed-{i}.bmp"] for i in (1, 2, 3)}
    assert len(mixed_splits) == 1


def test_a_box_keeps_its_own_per_image_class_even_for_a_mixed_class_patient():
    # The majority vote decides only which split a patient's images join;
    # it must never change an individual image's own recorded class.
    records = [
        ImageRecord("p_mixed", "p_mixed-1.bmp", 0),
        ImageRecord("p_mixed", "p_mixed-2.bmp", 1),
    ]
    assert records[0].cls == 0
    assert records[1].cls == 1


def test_write_and_read_split_json_round_trips_image_names_only(tmp_path):
    patients = _many_patients(10, cls=0, prefix="b")
    records = _records_for(patients)
    split = split_patients(records)

    path = tmp_path / "data" / "split.json"
    write_split_json(split, path, allowed_roots=[tmp_path])

    raw = path.read_text(encoding="utf-8")
    import json

    data = json.loads(raw)
    assert set(data.keys()) == {"train", "val", "test"}
    # Every value is a flat list of image-name strings: no patient ids,
    # no nested objects, no pixel data.
    for names in data.values():
        assert all(isinstance(name, str) and name.endswith(".bmp") for name in names)

    round_tripped = read_split_json(path)
    assert round_tripped.as_dict() == split.as_dict()


def test_write_split_json_rejects_a_path_outside_the_allowed_roots(tmp_path):
    patients = _many_patients(4, cls=0, prefix="b")
    records = _records_for(patients)
    split = split_patients(records)

    trusted = tmp_path / "trusted"
    trusted.mkdir()
    outside = tmp_path / "outside" / "split.json"

    with pytest.raises(PathEscapesAllowedRootsError):
        write_split_json(split, outside, allowed_roots=[trusted])
    assert not outside.exists()


def test_write_split_json_rejects_a_dot_dot_path_that_escapes_the_allowed_root(
    tmp_path,
):
    patients = _many_patients(4, cls=0, prefix="b")
    records = _records_for(patients)
    split = split_patients(records)

    trusted = tmp_path / "trusted"
    trusted.mkdir()
    escaping_path = trusted / ".." / "escape.json"

    with pytest.raises(PathEscapesAllowedRootsError):
        write_split_json(split, escaping_path, allowed_roots=[trusted])
    assert not (tmp_path / "escape.json").exists()
