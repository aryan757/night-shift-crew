from __future__ import annotations

import pytest

from conftest import write_xlsx
from dataprep.patient_info import ImageRecord, PatientInfoError, load_patient_info


def test_loads_one_record_per_data_row(tmp_path):
    path = tmp_path / "patients.xlsx"
    write_xlsx(
        path,
        [
            ("00001", 0, "00001.bmp", 101, "80-120", 1.2),
            ("00002", 1, "00002.bmp", 110, "80-120", 0.5),
        ],
    )
    records = load_patient_info(path)
    assert records == [
        ImageRecord("00001", "00001.bmp", 0, "80-120", 1.2),
        ImageRecord("00002", "00002.bmp", 1, "80-120", 0.5),
    ]


def test_keeps_a_multi_image_patients_rows_in_order(tmp_path):
    path = tmp_path / "patients.xlsx"
    write_xlsx(
        path,
        [
            ("10006", 1, "10006-2.bmp", 144, "160-200", 2.07),
            ("10006", 1, "10006-3.bmp", 143, "160-200", 1.39),
            ("10006", 1, "10006-5.bmp", 125, "160-200", 1.05),
        ],
    )
    records = load_patient_info(path)
    assert [r.patient_index for r in records] == ["10006", "10006", "10006"]
    assert [r.img_name for r in records] == ["10006-2.bmp", "10006-3.bmp", "10006-5.bmp"]


def test_missing_scale_category_or_gt_cm2_columns_default_to_none(tmp_path):
    path = tmp_path / "patients.xlsx"
    import openpyxl

    workbook = openpyxl.Workbook()
    worksheet = workbook.active
    worksheet.append(("patient_index", "Benign(0)\nmalignant(1)", "img_names"))
    worksheet.append(("00001", 0, "00001.bmp"))
    workbook.save(path)

    records = load_patient_info(path)
    assert records == [ImageRecord("00001", "00001.bmp", 0, None, None)]


def test_missing_required_column_raises_patient_info_error(tmp_path):
    path = tmp_path / "patients.xlsx"
    import openpyxl

    workbook = openpyxl.Workbook()
    worksheet = workbook.active
    worksheet.append(("patient_index", "img_names"))  # missing the class column
    worksheet.append(("00001", "00001.bmp"))
    workbook.save(path)

    with pytest.raises(PatientInfoError, match="Benign"):
        load_patient_info(path)


def test_trailing_blank_rows_are_skipped(tmp_path):
    path = tmp_path / "patients.xlsx"
    write_xlsx(path, [("00001", 0, "00001.bmp", 101, "80-120", 1.2)])
    # openpyxl can yield an all-None row after the real data on some
    # workbooks; simulate that directly rather than relying on a specific
    # save/load round trip to reproduce it.
    import openpyxl

    workbook = openpyxl.load_workbook(path)
    worksheet = workbook.active
    worksheet.append((None, None, None, None, None, None))
    workbook.save(path)

    records = load_patient_info(path)
    assert len(records) == 1
