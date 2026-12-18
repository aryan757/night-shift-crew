"""The 70/15/15, patient-level, class-stratified train/val/test split.

Every image of a given patient goes to the same split, so a patient never
appears in two splits (38 of the real dataset's 816 patients have more
than one image). The committed split file lists image names only, no
patient ids: see write_split_json.
"""

from __future__ import annotations

import json
import random
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

from common import safe_paths

from .patient_info import ImageRecord

SPLIT_SEED = 42
SPLIT_RATIOS = (0.70, 0.15, 0.15)  # train, val, test
SPLIT_NAMES = ("train", "val", "test")


@dataclass(frozen=True)
class PatientSplit:
    train: list[str]
    val: list[str]
    test: list[str]

    def as_dict(self) -> dict[str, list[str]]:
        return {"train": self.train, "val": self.val, "test": self.test}


def patient_majority_class(records: list[ImageRecord]) -> int:
    """The class used only to decide which split a patient's images join.

    The real BUSI-WHU dataset has no patient whose images disagree on
    class, so for real data this is a no-op: the "vote" always returns
    that patient's single class. It exists, and is tested with a
    synthetic mixed-class fixture, only to prove the vote path does not
    crash if that assumption is ever wrong — not to claim real data
    exercises the tie-breaking path. Counter.most_common() breaks a tie
    by which class was first seen for that patient in `records`'
    original order: deterministic for a fixed input, but an arbitrary
    choice of meaning, since it never happens on the real data.

    This value never changes a box's own class: every box keeps its
    image's own per-image class from ImageRecord.cls (see
    masks_to_boxes.py and prepare.py), regardless of this vote.
    """
    counts = Counter(record.cls for record in records)
    return counts.most_common(1)[0][0]


def _split_sizes(n: int, ratios: tuple[float, float, float]) -> tuple[int, int, int]:
    """Converts a ratio triple into patient counts that sum to exactly n."""
    train_n = min(round(n * ratios[0]), n)
    val_n = min(round(n * ratios[1]), n - train_n)
    test_n = n - train_n - val_n
    return train_n, val_n, test_n


def split_patients(
    records: list[ImageRecord],
    seed: int = SPLIT_SEED,
    ratios: tuple[float, float, float] = SPLIT_RATIOS,
) -> PatientSplit:
    """Splits images 70/15/15 by patient, stratified by class, seed 42."""
    by_patient: dict[str, list[ImageRecord]] = defaultdict(list)
    for record in records:
        by_patient[record.patient_index].append(record)

    by_class: dict[int, list[str]] = defaultdict(list)
    for patient_index, patient_records in by_patient.items():
        by_class[patient_majority_class(patient_records)].append(patient_index)

    assignment: dict[str, str] = {}
    for cls in sorted(by_class):
        patient_ids = sorted(by_class[cls])  # deterministic order before shuffling
        rng = random.Random(f"night-shift-vision-split:{seed}:{cls}")
        rng.shuffle(patient_ids)
        train_n, val_n, _test_n = _split_sizes(len(patient_ids), ratios)
        for patient_id in patient_ids[:train_n]:
            assignment[patient_id] = "train"
        for patient_id in patient_ids[train_n : train_n + val_n]:
            assignment[patient_id] = "val"
        for patient_id in patient_ids[train_n + val_n :]:
            assignment[patient_id] = "test"

    result: dict[str, list[str]] = {name: [] for name in SPLIT_NAMES}
    for patient_index, patient_records in by_patient.items():
        split_name = assignment[patient_index]
        for record in patient_records:
            result[split_name].append(record.img_name)

    for split_name in result:
        result[split_name].sort()

    return PatientSplit(train=result["train"], val=result["val"], test=result["test"])


def write_split_json(split: PatientSplit, path: Path, allowed_roots) -> None:
    """Writes the committed split file: image names only, no patient ids.

    `path` is resolved and checked against `allowed_roots` before its
    parent directory is created or the file is opened for writing; see
    common.safe_paths.require_within_allowed_roots.
    """
    resolved = safe_paths.require_within_allowed_roots(path, allowed_roots)
    resolved.parent.mkdir(parents=True, exist_ok=True)
    with resolved.open("w", encoding="utf-8") as handle:
        json.dump(split.as_dict(), handle, indent=2, sort_keys=True)
        handle.write("\n")


def read_split_json(path: Path) -> PatientSplit:
    with Path(path).open("r", encoding="utf-8") as handle:
        data = json.load(handle)
    return PatientSplit(train=data["train"], val=data["val"], test=data["test"])
