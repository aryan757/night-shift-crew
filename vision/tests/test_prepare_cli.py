from __future__ import annotations

import json

import pytest

from conftest import make_region_mask, write_busi_zip, write_xlsx
from dataprep.checksums import sha256_of
from dataprep.prepare import main


def _tiny_dataset(tmp_path):
    mask = make_region_mask(16, 16, [(3, 3, 12, 12)])
    zip_path = tmp_path / "BUSI-WHU.zip"
    write_busi_zip(zip_path, {"00001.bmp": mask}, {"00001.bmp": mask})
    xlsx_path = tmp_path / "Patient_infos_BUSI-WHU.xlsx"
    write_xlsx(xlsx_path, [("00001", 0, "00001.bmp", 100, "80-120", 1.0)])
    return zip_path, xlsx_path


def test_main_errors_without_zip_or_xlsx_paths(monkeypatch):
    monkeypatch.delenv("BUSI_ZIP_PATH", raising=False)
    monkeypatch.delenv("BUSI_XLSX_PATH", raising=False)
    with pytest.raises(SystemExit) as excinfo:
        main([])
    assert excinfo.value.code == 2


def test_main_rejects_a_dataset_that_does_not_match_the_real_checksums(
    tmp_path, monkeypatch
):
    zip_path, xlsx_path = _tiny_dataset(tmp_path)

    # main() verifies against the real BUSI-WHU checksums by default; this
    # tiny synthetic dataset cannot match those, so this exercises the
    # argument-wiring path (env vars -> convert_dataset's real arguments)
    # and expects the checksum step to reject it clearly rather than
    # silently converting unrelated data.
    monkeypatch.setenv("BUSI_ZIP_PATH", str(zip_path))
    monkeypatch.setenv("BUSI_XLSX_PATH", str(xlsx_path))
    monkeypatch.setenv("VISION_DATA_DIR", str(tmp_path / "yolo_out"))

    with pytest.raises(Exception):
        main(["--split-json", str(tmp_path / "data" / "split.json")])


def test_main_succeeds_end_to_end_via_its_own_cli_argument_wiring(
    tmp_path, monkeypatch, capsys
):
    zip_path, xlsx_path = _tiny_dataset(tmp_path)
    # main()'s CLI exposes no checksum override (the real checksums are
    # fixed constants, deliberately not configurable per run), so
    # monkeypatch those module constants to this synthetic dataset's own
    # checksums, exercising main()'s full success path -- its argument
    # parsing, env var defaults, and JSON summary printing -- without
    # needing the real BUSI-WHU files.
    import dataprep.prepare as prepare_module

    monkeypatch.setattr(
        prepare_module, "BUSI_ZIP_SHA256", sha256_of(zip_path, allowed_roots=[tmp_path])
    )
    monkeypatch.setattr(
        prepare_module, "BUSI_XLSX_SHA256", sha256_of(xlsx_path, allowed_roots=[tmp_path])
    )
    monkeypatch.setenv("BUSI_ZIP_PATH", str(zip_path))
    monkeypatch.setenv("BUSI_XLSX_PATH", str(xlsx_path))

    data_dir = tmp_path / "yolo_out"
    split_json_path = tmp_path / "data" / "split.json"
    exit_code = main(
        ["--data-dir", str(data_dir), "--split-json", str(split_json_path)]
    )

    assert exit_code == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["total_images"] == 1
    assert split_json_path.exists()
