"""Synthetic fixtures shared by the data-prep tests: tiny bmp masks, a
tiny xlsx workbook, and a tiny BUSI-WHU-shaped zip archive. None of these
read the real dataset, need a GPU, or need a key.
"""

from __future__ import annotations

import zipfile
from pathlib import Path

import numpy as np
import openpyxl
from PIL import Image

HEADER = (
    "patient_index",
    "Benign(0)\nmalignant(1)",
    "img_names",
    "scale(pixel/cm)",
    "scale_category",
    "gt(cm2)",
)


def save_bmp(path: Path, array: np.ndarray) -> None:
    """Writes a 2D uint8 array as a greyscale bmp, like the real masks/images."""
    Image.fromarray(array.astype("uint8"), mode="L").save(path, format="BMP")


def make_region_mask(height: int, width: int, regions: list[tuple[int, int, int, int]]) -> np.ndarray:
    """A black canvas with white rectangular regions at (y0, x0, y1, x1), inclusive."""
    mask = np.zeros((height, width), dtype=np.uint8)
    for y0, x0, y1, x1 in regions:
        mask[y0 : y1 + 1, x0 : x1 + 1] = 255
    return mask


def write_xlsx(path: Path, rows: list[tuple]) -> None:
    """Writes a tiny workbook shaped like Patient_infos_BUSI-WHU.xlsx.

    Each row is (patient_index, cls, img_name, scale_pixel_per_cm,
    scale_category, gt_cm2).
    """
    workbook = openpyxl.Workbook()
    worksheet = workbook.active
    worksheet.append(HEADER)
    for row in rows:
        worksheet.append(row)
    workbook.save(path)


def write_busi_zip(
    path: Path,
    images: dict[str, np.ndarray],
    masks: dict[str, np.ndarray],
) -> None:
    """Writes a zip shaped like BUSI-WHU.zip: img/<name> and gt/<stem>_anno.bmp."""
    with zipfile.ZipFile(path, "w") as archive:
        for name, array in images.items():
            tmp = path.parent / f"_tmp_img_{name}"
            save_bmp(tmp, array)
            archive.write(tmp, arcname=f"img/{name}")
            tmp.unlink()
        for name, array in masks.items():
            stem = Path(name).stem
            tmp = path.parent / f"_tmp_gt_{stem}"
            save_bmp(tmp, array)
            archive.write(tmp, arcname=f"gt/{stem}_anno.bmp")
            tmp.unlink()
