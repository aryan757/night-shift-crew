"""Reads the BUSI-WHU patient-info workbook into one record per image.

Confirmed against the real workbook at Patient_infos_BUSI-WHU.xlsx: 927
data rows, header columns including "patient_index",
"Benign(0)\\nmalignant(1)", "img_names", "scale_category" and "gt(cm2)".
Only the columns this project currently uses are kept; centroids,
diameters and pixel areas are read by nothing here and are intentionally
dropped.
"""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import openpyxl

CLASS_COLUMN = "Benign(0)\nmalignant(1)"
REQUIRED_COLUMNS = ("patient_index", CLASS_COLUMN, "img_names")


@dataclass(frozen=True)
class ImageRecord:
    """One image's row from the patient-info workbook.

    `cls` is per-image (0 = benign, 1 = malignant): every box drawn for
    this image keeps this value, never a patient-level vote. See
    patient_split.patient_majority_class for the one place a vote is
    taken, which decides only which split the patient's images land in.
    """

    patient_index: str
    img_name: str
    cls: int
    scale_category: str | None = None
    gt_cm2: float | None = None


class PatientInfoError(ValueError):
    """Raised when the workbook is missing a column this project needs."""


def load_patient_info(xlsx_path: Path) -> list[ImageRecord]:
    """Reads `xlsx_path` into one ImageRecord per non-empty data row."""
    workbook = openpyxl.load_workbook(xlsx_path, read_only=True, data_only=True)
    try:
        worksheet = workbook.active
        rows = worksheet.iter_rows(values_only=True)
        header = next(rows)
        column_index = {name: position for position, name in enumerate(header)}

        missing = [name for name in REQUIRED_COLUMNS if name not in column_index]
        if missing:
            raise PatientInfoError(
                f"Patient info workbook is missing required column(s): {missing}"
            )

        scale_category_idx = column_index.get("scale_category")
        gt_cm2_idx = column_index.get("gt(cm2)")

        records: list[ImageRecord] = []
        for row in rows:
            if row is None or row[column_index["patient_index"]] is None:
                continue
            records.append(
                ImageRecord(
                    patient_index=str(row[column_index["patient_index"]]),
                    img_name=str(row[column_index["img_names"]]),
                    cls=int(row[column_index[CLASS_COLUMN]]),
                    scale_category=(
                        str(row[scale_category_idx])
                        if scale_category_idx is not None and row[scale_category_idx] is not None
                        else None
                    ),
                    gt_cm2=(
                        float(row[gt_cm2_idx])
                        if gt_cm2_idx is not None and row[gt_cm2_idx] is not None
                        else None
                    ),
                )
            )
        return records
    finally:
        workbook.close()
