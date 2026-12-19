from __future__ import annotations

import pytest

from common.safe_paths import PathEscapesAllowedRootsError
from train.weights import resolve_weights_path, weights_dir


def test_weights_dir_is_a_fixed_subfolder_of_work_dir(tmp_path):
    assert weights_dir(tmp_path) == tmp_path / "weights"


def test_resolve_weights_path_downloads_a_missing_pretrained_checkpoint(tmp_path):
    calls = []

    def fake_download(model_name, target):
        calls.append((model_name, target))
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"fake-weights")

    result = resolve_weights_path(
        "yolo26n.pt", tmp_path, allowed_roots=[tmp_path], download_fn=fake_download
    )

    assert result == tmp_path / "weights" / "yolo26n.pt"
    assert result.exists()
    assert calls == [("yolo26n.pt", tmp_path / "weights" / "yolo26n.pt")]


def test_resolve_weights_path_skips_download_when_already_present(tmp_path):
    existing = tmp_path / "weights" / "yolo26n.pt"
    existing.parent.mkdir(parents=True)
    existing.write_bytes(b"already-here")

    calls = []

    def fake_download(model_name, target):
        calls.append((model_name, target))

    result = resolve_weights_path(
        "yolo26n.pt", tmp_path, allowed_roots=[tmp_path], download_fn=fake_download
    )

    assert result == existing
    assert calls == []  # never re-downloaded


def test_resolve_weights_path_never_resolves_into_the_current_directory(tmp_path):
    # Regression: the real smoke run found Ultralytics' own global
    # settings (or, absent that, the current working directory) used
    # instead of VISION_WORK_DIR when a pretrained name was passed
    # straight through. The resolved path must always be under the
    # given work_dir's own weights/ folder.
    result = resolve_weights_path(
        "yolo26n.pt",
        tmp_path,
        allowed_roots=[tmp_path],
        download_fn=lambda name, target: target.write_bytes(b"x"),
    )
    assert result.is_relative_to(tmp_path)
    assert result.parent.name == "weights"


def test_resolve_weights_path_returns_an_absolute_path_unchanged_when_already_absolute(
    tmp_path,
):
    # A resume substitutes the experiment's own last.pt (already
    # absolute); it must be validated and returned as-is, never treated
    # as a bare pretrained name to download.
    checkpoint = tmp_path / "experiments" / "exp-001" / "weights" / "last.pt"
    checkpoint.parent.mkdir(parents=True)
    checkpoint.write_bytes(b"checkpoint")

    calls = []
    result = resolve_weights_path(
        str(checkpoint),
        tmp_path,
        allowed_roots=[tmp_path],
        download_fn=lambda name, target: calls.append((name, target)),
    )

    assert result == checkpoint
    assert calls == []


def test_resolve_weights_path_rejects_an_absolute_path_outside_the_allowed_roots(
    tmp_path,
):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    outside_checkpoint = tmp_path / "outside" / "last.pt"
    outside_checkpoint.parent.mkdir()
    outside_checkpoint.write_bytes(b"checkpoint")

    with pytest.raises(PathEscapesAllowedRootsError):
        resolve_weights_path(str(outside_checkpoint), trusted, allowed_roots=[trusted])


def test_resolve_weights_path_rejects_a_work_dir_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    untrusted_work_dir = tmp_path / "untrusted"

    with pytest.raises(PathEscapesAllowedRootsError):
        resolve_weights_path(
            "yolo26n.pt",
            untrusted_work_dir,
            allowed_roots=[trusted],
            download_fn=lambda name, target: None,
        )
    assert not untrusted_work_dir.exists()
