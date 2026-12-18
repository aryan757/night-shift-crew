"""Orchestrates data prep: verify checksums, convert masks to YOLO boxes,
split by patient, and write the YOLO-format dataset outside the repo.

Run as a script (`python -m dataprep.prepare`) from inside vision/, with
VISION_PYTHON set to the project's venv interpreter. Nothing here copies
the zip, the xlsx, images or masks into the repository: only the split
file (image names only) is written inside the repo, at --split-json
(default data/split.json next to this vision/ directory).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from collections import Counter
from pathlib import Path

from common import safe_paths

from . import checksums
from .masks_to_boxes import boxes_from_mask_file
from .patient_info import load_patient_info
from .patient_split import split_patients, write_split_json

# These describe one specific release of BUSI-WHU (confirmed against the
# files on disk during Milestone 3); they are not secrets and are not
# configurable per run, because a different value would mean a different
# dataset, which every experiment's fairness guarantees depend on being
# fixed.
BUSI_ZIP_SHA256 = "5d10c0bb931666e9cff48db9161febc0ec0c74e4b611c2edcbb9726f6d9d74cc"
BUSI_XLSX_SHA256 = "14f6bb5332036218e4c59d119d12ea67281b0a4d1373668d35530763f9121d44"

DEFAULT_DATA_DIR = "/Users/aryan/datasets/busi_whu/yolo_v1"
REPO_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_SPLIT_JSON = REPO_ROOT / "data" / "split.json"


def extract_dataset(zip_path: Path, dest_dir: Path) -> None:
    """Extracts `zip_path` into `dest_dir`, rejecting any archive member
    whose resolved target would land outside `dest_dir` (zip-slip); see
    common.safe_paths.safe_extract.
    """
    safe_paths.safe_extract(zip_path, dest_dir)


def mask_path_for(img_name: str, extracted_dir: Path) -> Path:
    stem = Path(img_name).stem
    return extracted_dir / "gt" / f"{stem}_anno.bmp"


def image_path_for(img_name: str, extracted_dir: Path) -> Path:
    return extracted_dir / "img" / img_name


def convert_dataset(
    zip_path: Path,
    xlsx_path: Path,
    data_dir: Path,
    split_json_path: Path,
    zip_sha256: str | None = None,
    xlsx_sha256: str | None = None,
    allowed_roots: list[Path] | None = None,
) -> dict:
    """Verifies both checksums, extracts the zip, converts every mask to
    YOLO boxes, writes the YOLO-format dataset to `data_dir`, and writes
    the committed split file to `split_json_path`.

    Every CLI/env-supplied path (`zip_path`, `xlsx_path`, `data_dir`,
    `split_json_path`) is resolved and checked against `allowed_roots`
    before anything is opened or written; see
    common.safe_paths.require_within_allowed_roots. `allowed_roots`
    defaults to common.safe_paths.default_allowed_roots() (VISION_DATA_DIR,
    VISION_WORK_DIR, the folders containing BUSI_ZIP_PATH/BUSI_XLSX_PATH,
    and the repo's data/ folder) when not given explicitly; tests pass
    their own tmp_path-based roots.

    Checksums are verified before anything else runs, so a mismatch
    raises checksums.ChecksumMismatchError before the zip is ever opened
    or any file is written.

    Returns a small summary dict of counts, for a human to sanity-check
    against the dataset's known real-data counts.
    """
    zip_path = Path(zip_path)
    xlsx_path = Path(xlsx_path)
    data_dir = Path(data_dir)
    split_json_path = Path(split_json_path)
    # Read the module-level constants at call time (not as default
    # parameter values bound at import time), so a test can monkeypatch
    # them to exercise the full pipeline without the real dataset files.
    zip_sha256 = zip_sha256 if zip_sha256 is not None else BUSI_ZIP_SHA256
    xlsx_sha256 = xlsx_sha256 if xlsx_sha256 is not None else BUSI_XLSX_SHA256

    roots = (
        list(allowed_roots)
        if allowed_roots is not None
        else safe_paths.default_allowed_roots()
    )

    zip_path = safe_paths.require_within_allowed_roots(zip_path, roots)
    xlsx_path = safe_paths.require_within_allowed_roots(xlsx_path, roots)
    data_dir = safe_paths.require_within_allowed_roots(data_dir, roots)
    split_json_path = safe_paths.require_within_allowed_roots(split_json_path, roots)

    checksums.verify_checksum(zip_path, zip_sha256, allowed_roots=roots)
    checksums.verify_checksum(xlsx_path, xlsx_sha256, allowed_roots=roots)

    records = load_patient_info(xlsx_path)
    split = split_patients(records)
    write_split_json(split, split_json_path, allowed_roots=roots)

    extracted_dir = data_dir / "_extracted"
    extract_dataset(zip_path, extracted_dir)

    for split_name in ("train", "val", "test"):
        (data_dir / "images" / split_name).mkdir(parents=True, exist_ok=True)
        (data_dir / "labels" / split_name).mkdir(parents=True, exist_ok=True)

    by_img_name = {record.img_name: record for record in records}

    image_counts = {"train": 0, "val": 0, "test": 0}
    box_counts = {"train": 0, "val": 0, "test": 0}
    for split_name, img_names in split.as_dict().items():
        for img_name in img_names:
            record = by_img_name[img_name]
            mask_path = mask_path_for(img_name, extracted_dir)
            boxes = boxes_from_mask_file(mask_path, cls=record.cls)

            image_counts[split_name] += 1
            box_counts[split_name] += len(boxes)

            src_image = image_path_for(img_name, extracted_dir)
            dest_image = data_dir / "images" / split_name / img_name
            dest_image.write_bytes(src_image.read_bytes())

            label_name = f"{Path(img_name).stem}.txt"
            dest_label = data_dir / "labels" / split_name / label_name
            lines = "\n".join(box.as_line() for box in boxes)
            dest_label.write_text(lines + ("\n" if boxes else ""), encoding="utf-8")

    patients_by_split = {
        split_name: sorted({by_img_name[name].patient_index for name in names})
        for split_name, names in split.as_dict().items()
    }
    class_counts = Counter(record.cls for record in records)

    return {
        "images": image_counts,
        "boxes": box_counts,
        "patients": {name: len(ids) for name, ids in patients_by_split.items()},
        "total_images": len(records),
        "total_patients": len({record.patient_index for record in records}),
        "class_counts": {str(cls): count for cls, count in class_counts.items()},
        "data_dir": str(data_dir),
        "split_json_path": str(split_json_path),
    }


def _env_path(name: str) -> Path | None:
    value = os.environ.get(name)
    return Path(value) if value else None


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--zip-path",
        type=Path,
        default=_env_path("BUSI_ZIP_PATH"),
        help="Path to BUSI-WHU.zip (default: $BUSI_ZIP_PATH)",
    )
    parser.add_argument(
        "--xlsx-path",
        type=Path,
        default=_env_path("BUSI_XLSX_PATH"),
        help="Path to Patient_infos_BUSI-WHU.xlsx (default: $BUSI_XLSX_PATH)",
    )
    parser.add_argument(
        "--data-dir",
        type=Path,
        default=Path(os.environ.get("VISION_DATA_DIR", DEFAULT_DATA_DIR)),
        help="Where to write the converted YOLO dataset (outside the repo)",
    )
    parser.add_argument(
        "--split-json",
        type=Path,
        default=DEFAULT_SPLIT_JSON,
        help="Where to write the committed split file (image names only)",
    )
    args = parser.parse_args(argv)

    if args.zip_path is None or args.xlsx_path is None:
        parser.error(
            "--zip-path/BUSI_ZIP_PATH and --xlsx-path/BUSI_XLSX_PATH are both required"
        )

    summary = convert_dataset(
        zip_path=args.zip_path,
        xlsx_path=args.xlsx_path,
        data_dir=args.data_dir,
        split_json_path=args.split_json,
    )
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
