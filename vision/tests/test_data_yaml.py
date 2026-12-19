from __future__ import annotations

import pytest

from common.classes import CLASS_NAMES
from common.safe_paths import PathEscapesAllowedRootsError
from train.data_yaml import data_yaml_text, generate_data_yaml


def test_data_yaml_text_lists_both_classes_by_id():
    text = data_yaml_text("/some/data/dir")
    assert 'path: "/some/data/dir"' in text
    assert "train: images/train" in text
    assert "val: images/val" in text
    assert "test: images/test" in text
    for class_id, name in CLASS_NAMES.items():
        assert f'{class_id}: "{name}"' in text


def test_data_yaml_text_escapes_quotes_and_backslashes():
    text = data_yaml_text('C:\\weird "path"')
    assert '\\\\weird \\"path\\"' in text


def test_generate_data_yaml_writes_a_file_inside_the_work_dir(tmp_path):
    work_dir = tmp_path / "work"
    data_dir = tmp_path / "data"
    data_dir.mkdir()

    target = generate_data_yaml(work_dir, data_dir, allowed_roots=[tmp_path])

    assert target == work_dir / "data.yaml"
    assert target.exists()
    content = target.read_text(encoding="utf-8")
    assert str(data_dir) in content
    assert "0: \"benign\"" in content
    assert "1: \"malignant\"" in content


def test_generate_data_yaml_rejects_a_work_dir_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    data_dir = trusted / "data"
    data_dir.mkdir()
    untrusted_work_dir = tmp_path / "untrusted"

    with pytest.raises(PathEscapesAllowedRootsError):
        generate_data_yaml(untrusted_work_dir, data_dir, allowed_roots=[trusted])
    assert not untrusted_work_dir.exists()


def test_generate_data_yaml_rejects_a_data_dir_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    work_dir = trusted / "work"
    untrusted_data_dir = tmp_path / "untrusted_data"

    with pytest.raises(PathEscapesAllowedRootsError):
        generate_data_yaml(work_dir, untrusted_data_dir, allowed_roots=[trusted])
