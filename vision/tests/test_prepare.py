from __future__ import annotations

import json

import pytest

from conftest import make_region_mask, write_busi_zip, write_xlsx
from dataprep.checksums import ChecksumMismatchError, sha256_of
from dataprep.prepare import convert_dataset


def _tiny_dataset(tmp_path):
    """A tiny BUSI-WHU-shaped zip + xlsx: 2 single-image patients (one
    benign, one malignant) and 1 multi-image malignant patient.
    """
    region_mask = make_region_mask(16, 16, [(3, 3, 12, 12)])  # 10x10=100px
    small_mask = make_region_mask(16, 16, [(0, 0, 2, 2)])  # 3x3=9px, dropped

    images = {
        "00001.bmp": region_mask,  # reuse the mask array as a stand-in image
        "00002.bmp": region_mask,
        "p3-1.bmp": region_mask,
        "p3-2.bmp": small_mask,
    }
    masks = {
        "00001.bmp": region_mask,  # 1 qualifying box
        "00002.bmp": region_mask,  # 1 qualifying box
        "p3-1.bmp": region_mask,  # 1 qualifying box
        "p3-2.bmp": small_mask,  # 0 qualifying boxes
    }

    zip_path = tmp_path / "BUSI-WHU.zip"
    write_busi_zip(zip_path, images, masks)

    xlsx_path = tmp_path / "Patient_infos_BUSI-WHU.xlsx"
    write_xlsx(
        xlsx_path,
        [
            ("00001", 0, "00001.bmp", 100, "80-120", 1.0),
            ("00002", 1, "00002.bmp", 100, "80-120", 1.0),
            ("p3", 1, "p3-1.bmp", 100, "80-120", 1.0),
            ("p3", 1, "p3-2.bmp", 100, "80-120", 1.0),
        ],
    )
    return zip_path, xlsx_path


def test_a_checksum_mismatch_raises_before_any_conversion_runs(tmp_path):
    zip_path, xlsx_path = _tiny_dataset(tmp_path)
    real_zip_sha256 = sha256_of(zip_path)
    real_xlsx_sha256 = sha256_of(xlsx_path)

    data_dir = tmp_path / "yolo_out"
    split_json_path = tmp_path / "data" / "split.json"

    with pytest.raises(ChecksumMismatchError):
        convert_dataset(
            zip_path=zip_path,
            xlsx_path=xlsx_path,
            data_dir=data_dir,
            split_json_path=split_json_path,
            zip_sha256="0" * 64,  # deliberately wrong
            xlsx_sha256=real_xlsx_sha256,
        )

    # Nothing was written: no extraction, no split file, no YOLO tree.
    assert not data_dir.exists()
    assert not split_json_path.exists()


def test_a_bad_xlsx_checksum_also_raises_before_conversion(tmp_path):
    zip_path, xlsx_path = _tiny_dataset(tmp_path)
    real_zip_sha256 = sha256_of(zip_path)

    data_dir = tmp_path / "yolo_out"
    split_json_path = tmp_path / "data" / "split.json"

    with pytest.raises(ChecksumMismatchError):
        convert_dataset(
            zip_path=zip_path,
            xlsx_path=xlsx_path,
            data_dir=data_dir,
            split_json_path=split_json_path,
            zip_sha256=real_zip_sha256,
            xlsx_sha256="0" * 64,  # deliberately wrong
        )

    assert not data_dir.exists()
    assert not split_json_path.exists()


def test_the_full_pipeline_converts_masks_splits_by_patient_and_writes_yolo_files(
    tmp_path,
):
    zip_path, xlsx_path = _tiny_dataset(tmp_path)
    real_zip_sha256 = sha256_of(zip_path)
    real_xlsx_sha256 = sha256_of(xlsx_path)

    data_dir = tmp_path / "yolo_out"
    split_json_path = tmp_path / "data" / "split.json"

    summary = convert_dataset(
        zip_path=zip_path,
        xlsx_path=xlsx_path,
        data_dir=data_dir,
        split_json_path=split_json_path,
        zip_sha256=real_zip_sha256,
        xlsx_sha256=real_xlsx_sha256,
    )

    assert summary["total_images"] == 4
    assert summary["total_patients"] == 3  # 00001, 00002, p3
    assert summary["class_counts"] == {"0": 1, "1": 3}
    assert sum(summary["images"].values()) == 4
    # p3's two images (1 box + 0 boxes) contribute 1 box; 00001 and 00002
    # each contribute 1 box: 3 boxes total, however they land across splits.
    assert sum(summary["boxes"].values()) == 3

    # The committed split file lists image names only.
    split_data = json.loads(split_json_path.read_text(encoding="utf-8"))
    all_split_names = split_data["train"] + split_data["val"] + split_data["test"]
    assert sorted(all_split_names) == ["00001.bmp", "00002.bmp", "p3-1.bmp", "p3-2.bmp"]

    # p3's two images never split apart.
    p3_splits = {
        split_name
        for split_name, names in split_data.items()
        if "p3-1.bmp" in names or "p3-2.bmp" in names
    }
    assert len(p3_splits) == 1
    one_split = next(iter(p3_splits))
    assert "p3-1.bmp" in split_data[one_split]
    assert "p3-2.bmp" in split_data[one_split]

    # Every image was copied, and every label file was written, inside the
    # split directory its image actually landed in.
    for split_name, names in split_data.items():
        for name in names:
            assert (data_dir / "images" / split_name / name).exists()
            label_path = data_dir / "labels" / split_name / f"{name[:-4]}.txt"
            assert label_path.exists()

    # 00001.bmp (class 0) got exactly one box, labeled class 0.
    one_split = next(s for s, names in split_data.items() if "00001.bmp" in names)
    label_lines = (data_dir / "labels" / one_split / "00001.txt").read_text().splitlines()
    assert len(label_lines) == 1
    assert label_lines[0].startswith("0 ")

    # p3-2.bmp (small mask, 0 qualifying regions) got an empty label file.
    p3_2_split = next(s for s, names in split_data.items() if "p3-2.bmp" in names)
    label_text = (data_dir / "labels" / p3_2_split / "p3-2.txt").read_text()
    assert label_text == ""

    # The real zip/xlsx were never copied into data_dir; only the
    # converted images/labels tree and the extraction scratch dir exist.
    assert not (data_dir / "BUSI-WHU.zip").exists()
    assert not (data_dir / "Patient_infos_BUSI-WHU.xlsx").exists()
