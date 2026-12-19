from __future__ import annotations

import zipfile

import pytest

from common.safe_paths import (
    PathEscapesAllowedRootsError,
    UnsafeArchiveMemberError,
    default_allowed_roots,
    require_within_allowed_roots,
    safe_extract,
)


def test_require_within_allowed_roots_accepts_a_path_inside_a_root(tmp_path):
    root = tmp_path / "trusted"
    root.mkdir()
    path = root / "sub" / "file.bin"
    path.parent.mkdir()
    path.write_bytes(b"ok")

    resolved = require_within_allowed_roots(path, [root])
    assert resolved == path.resolve()


def test_require_within_allowed_roots_accepts_the_root_itself(tmp_path):
    root = tmp_path / "trusted"
    root.mkdir()
    assert require_within_allowed_roots(root, [root]) == root.resolve()


def test_require_within_allowed_roots_rejects_a_sibling_directory(tmp_path):
    root = tmp_path / "trusted"
    root.mkdir()
    sibling = tmp_path / "untrusted" / "file.bin"
    sibling.parent.mkdir()
    sibling.write_bytes(b"secret")

    with pytest.raises(PathEscapesAllowedRootsError) as excinfo:
        require_within_allowed_roots(sibling, [root])
    assert str(sibling.resolve()) in str(excinfo.value)


def test_require_within_allowed_roots_rejects_a_dot_dot_escape(tmp_path):
    root = tmp_path / "trusted"
    root.mkdir()
    escaping = root / ".." / "escape.bin"

    with pytest.raises(PathEscapesAllowedRootsError):
        require_within_allowed_roots(escaping, [root])


def test_require_within_allowed_roots_accepts_any_matching_root_in_a_list(tmp_path):
    root_a = tmp_path / "a"
    root_b = tmp_path / "b"
    root_a.mkdir()
    root_b.mkdir()
    path_in_b = root_b / "file.bin"
    path_in_b.write_bytes(b"ok")

    resolved = require_within_allowed_roots(path_in_b, [root_a, root_b])
    assert resolved == path_in_b.resolve()


def test_default_allowed_roots_always_includes_the_repo_data_dir():
    roots = default_allowed_roots()
    assert any(root.name == "data" for root in roots)


def test_default_allowed_roots_always_includes_champion_json():
    roots = default_allowed_roots()
    assert any(root.name == "champion.json" for root in roots)


def test_default_allowed_roots_picks_up_env_vars(tmp_path, monkeypatch):
    data_dir = tmp_path / "yolo_v1"
    work_dir = tmp_path / "work"
    zip_path = tmp_path / "dataset" / "BUSI-WHU.zip"
    xlsx_path = tmp_path / "dataset" / "Patient_infos_BUSI-WHU.xlsx"

    monkeypatch.setenv("VISION_DATA_DIR", str(data_dir))
    monkeypatch.setenv("VISION_WORK_DIR", str(work_dir))
    monkeypatch.setenv("BUSI_ZIP_PATH", str(zip_path))
    monkeypatch.setenv("BUSI_XLSX_PATH", str(xlsx_path))

    roots = default_allowed_roots()
    assert data_dir in roots
    assert work_dir in roots
    assert zip_path.parent in roots
    assert xlsx_path.parent in roots


def test_default_allowed_roots_omits_unset_env_vars(monkeypatch):
    for name in ("VISION_DATA_DIR", "VISION_WORK_DIR", "BUSI_ZIP_PATH", "BUSI_XLSX_PATH"):
        monkeypatch.delenv(name, raising=False)

    roots = default_allowed_roots()
    assert len(roots) == 2  # the repo's data/ folder and champion.json, always


def _write_zip_with_members(zip_path, members: dict[str, bytes]) -> None:
    with zipfile.ZipFile(zip_path, "w") as archive:
        for name, content in members.items():
            archive.writestr(name, content)


def test_safe_extract_writes_well_formed_members_into_dest_dir(tmp_path):
    zip_path = tmp_path / "archive.zip"
    _write_zip_with_members(
        zip_path,
        {"a.txt": b"hello", "sub/b.txt": b"world"},
    )
    dest_dir = tmp_path / "out"

    safe_extract(zip_path, dest_dir)

    assert (dest_dir / "a.txt").read_bytes() == b"hello"
    assert (dest_dir / "sub" / "b.txt").read_bytes() == b"world"


def test_safe_extract_creates_an_explicit_directory_member(tmp_path):
    # BUSI-WHU.zip itself carries explicit directory entries (gt/, img/)
    # before their files; a ZipInfo for a directory has is_dir() True and
    # must be mkdir'd, not opened and read as file content.
    zip_path = tmp_path / "archive.zip"
    with zipfile.ZipFile(zip_path, "w") as archive:
        archive.writestr("sub/", "")
        archive.writestr("sub/file.txt", "content")
    dest_dir = tmp_path / "out"

    safe_extract(zip_path, dest_dir)

    assert (dest_dir / "sub").is_dir()
    assert (dest_dir / "sub" / "file.txt").read_bytes() == b"content"


def test_safe_extract_rejects_a_dot_dot_zip_slip_member(tmp_path):
    zip_path = tmp_path / "archive.zip"
    _write_zip_with_members(
        zip_path,
        {"a.txt": b"hello", "../evil.txt": b"pwned"},
    )
    dest_dir = tmp_path / "out"

    with pytest.raises(UnsafeArchiveMemberError):
        safe_extract(zip_path, dest_dir)

    # Nothing was written, including the well-formed member that came
    # before the malicious one in the archive: every member is validated
    # before any of them is written.
    assert not (dest_dir / "a.txt").exists()
    assert not (tmp_path / "evil.txt").exists()


def test_safe_extract_rejects_an_absolute_path_member(tmp_path):
    zip_path = tmp_path / "archive.zip"
    outside_target = tmp_path / "elsewhere" / "evil.txt"
    _write_zip_with_members(
        zip_path,
        {str(outside_target): b"pwned"},  # an absolute-looking member name
    )
    dest_dir = tmp_path / "out"

    with pytest.raises(UnsafeArchiveMemberError):
        safe_extract(zip_path, dest_dir)
    assert not outside_target.exists()
