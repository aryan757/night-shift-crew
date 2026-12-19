"""Path-safety helpers used at every CLI/env-supplied path this project
opens or writes, and at every zip archive member it extracts.

Fixes SonarQube pythonsecurity:S8707 (path traversal via unvalidated
CLI/env-derived paths): every function that opens or writes a path
reachable from a command-line argument or environment variable first
resolves it with `Path.resolve()` and checks it falls inside an allowed
root directory, raising before any file is touched if it does not.
`safe_extract` additionally rejects any zip member whose own name would
extract outside its destination folder (zip-slip), extracting member by
member instead of calling `ZipFile.extractall()` on an unvalidated path.
"""

from __future__ import annotations

import os
import zipfile
from pathlib import Path

# vision/common/safe_paths.py -> vision/common -> vision -> repo root,
# the same parents[2] pattern dataprep/prepare.py uses for its own
# REPO_ROOT, since both files sit two directories under vision/.
REPO_ROOT = Path(__file__).resolve().parents[2]
REPO_DATA_DIR = REPO_ROOT / "data"
# champion.json sits at the repo root, not under data/, but is a single
# known file every allowed caller may read and update (never a whole-repo
# root): the noise-measurement and, later, champion/baseline writers
# need it explicitly allowed.
REPO_CHAMPION_JSON = REPO_ROOT / "champion.json"


class PathEscapesAllowedRootsError(ValueError):
    """A resolved path fell outside every allowed root directory."""

    def __init__(self, path: Path, allowed_roots: list[Path]) -> None:
        self.path = path
        self.allowed_roots = allowed_roots
        super().__init__(
            f"{path} is outside every allowed root: "
            f"{[str(root) for root in allowed_roots]}"
        )


class UnsafeArchiveMemberError(ValueError):
    """A zip archive member's name would extract outside its destination."""


def _is_within(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def require_within_allowed_roots(path: Path | str, allowed_roots) -> Path:
    """Resolves `path` and returns it, or raises PathEscapesAllowedRootsError.

    `path` passes when its resolved form equals, or sits inside, at least
    one of `allowed_roots` (each resolved the same way). Callers must open
    or write the *returned* resolved path, never the raw input, so every
    downstream use sees the validated value.
    """
    resolved = Path(path).resolve()
    resolved_roots = [Path(root).resolve() for root in allowed_roots]
    for root in resolved_roots:
        if resolved == root or _is_within(resolved, root):
            return resolved
    raise PathEscapesAllowedRootsError(resolved, resolved_roots)


def default_allowed_roots() -> list[Path]:
    """The project's fixed, trusted root directories.

    Always includes the repository's own data/ folder. Also includes
    VISION_DATA_DIR, VISION_WORK_DIR, and the folders containing
    BUSI_ZIP_PATH and BUSI_XLSX_PATH, each only when that environment
    variable is set. Used whenever a caller does not supply its own
    `allowed_roots` list explicitly.
    """
    roots: list[Path] = [REPO_DATA_DIR, REPO_CHAMPION_JSON]
    for env_name in ("VISION_DATA_DIR", "VISION_WORK_DIR"):
        value = os.environ.get(env_name)
        if value:
            roots.append(Path(value))
    for env_name in ("BUSI_ZIP_PATH", "BUSI_XLSX_PATH"):
        value = os.environ.get(env_name)
        if value:
            roots.append(Path(value).parent)
    return roots


def safe_extract(zip_path: Path | str, dest_dir: Path | str) -> None:
    """Extracts `zip_path` into `dest_dir`, member by member.

    Every member's target path is resolved and checked against `dest_dir`
    before anything is written; a member whose name would land outside
    `dest_dir` (an absolute path, a "../" escape, or a resolved symlink
    trick) raises UnsafeArchiveMemberError before any file from the
    archive is written, not partway through extraction.
    """
    dest_dir = Path(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)
    dest_resolved = dest_dir.resolve()

    with zipfile.ZipFile(zip_path) as archive:
        planned: list[tuple[zipfile.ZipInfo, Path]] = []
        for member in archive.infolist():
            target = (dest_resolved / member.filename).resolve()
            if not (target == dest_resolved or _is_within(target, dest_resolved)):
                raise UnsafeArchiveMemberError(
                    f"archive member {member.filename!r} would extract to "
                    f"{target}, outside {dest_resolved}"
                )
            planned.append((member, target))

        for member, target in planned:
            if member.is_dir():
                target.mkdir(parents=True, exist_ok=True)
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            with archive.open(member) as source, target.open("wb") as handle:
                handle.write(source.read())
