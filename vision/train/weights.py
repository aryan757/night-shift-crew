"""Resolves a pretrained Ultralytics weight name to an absolute path
under VISION_WORK_DIR/weights/, downloading it there if missing.

Fixes a real smoke-test bug: letting Ultralytics resolve "yolo26n.pt" on
its own depends on its global settings (on the machine this was smoke
tested on, `SETTINGS["weights_dir"]` points at an unrelated project's
folder) or, absent that, the current working directory -- neither of
which this project controls or wants. Every caller instead resolves the
weight through this module first, and passes the resulting absolute
path to Ultralytics, never a bare name.
"""

from __future__ import annotations

from pathlib import Path
from typing import Callable

from common import safe_paths
from common.stdout_guard import quiet_stdout

DownloadFn = Callable[[str, Path], None]


def weights_dir(work_dir: Path) -> Path:
    return Path(work_dir) / "weights"


def resolve_weights_path(
    model_name: str,
    work_dir: Path,
    allowed_roots,
    download_fn: DownloadFn | None = None,
) -> Path:
    """Returns the absolute path `model_name` should be loaded from.

    If `model_name` is already an absolute path (as it is on a resume,
    where train.trainer.resolve_model_source substitutes the
    experiment's own last.pt), it is returned as-is after being
    validated against `allowed_roots` -- never re-downloaded or moved.

    Otherwise `model_name` names a pretrained checkpoint (e.g.
    "yolo26n.pt"). Its target path is `VISION_WORK_DIR/weights/<name>`,
    validated against `allowed_roots` via `work_dir`. If it is not
    already there, `download_fn` (defaulting to the real Ultralytics
    download) fetches it directly to that path; `download_fn` is never
    exercised by an automated test in this milestone (see the manual
    smoke test, Milestone 7, for the one place it runs for real).
    """
    candidate = Path(model_name)
    if candidate.is_absolute():
        return safe_paths.require_within_allowed_roots(candidate, allowed_roots)

    resolved_work_dir = safe_paths.require_within_allowed_roots(work_dir, allowed_roots)
    target_dir = weights_dir(resolved_work_dir)
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / model_name

    if not target.exists():
        download = download_fn or _real_download_fn
        download(model_name, target)

    return target


def _real_download_fn(model_name: str, target: Path) -> None:
    """Downloads `model_name` directly to `target` via Ultralytics' own
    attempt_download_asset. Local import: keeps this module torch-free
    for every automated test.
    """
    from ultralytics.utils.downloads import attempt_download_asset

    with quiet_stdout():  # the download prints its own progress to stdout
        downloaded = Path(attempt_download_asset(str(target)))
    if downloaded != target:
        target.parent.mkdir(parents=True, exist_ok=True)
        downloaded.replace(target)
