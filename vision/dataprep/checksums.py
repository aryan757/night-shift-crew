"""Checksum verification for the two external BUSI-WHU dataset files.

Both files live outside the repository (see VISION_* env vars in
prepare.py) and are never copied into it. Verifying a sha256 before any
conversion starts means a corrupted or substituted download is caught
immediately, instead of silently producing a wrong dataset.
"""

from __future__ import annotations

import hashlib
from pathlib import Path

from common import safe_paths


class ChecksumMismatchError(Exception):
    """Raised when a file's sha256 does not match the expected value."""

    def __init__(self, path: Path, expected: str, actual: str) -> None:
        self.path = path
        self.expected = expected
        self.actual = actual
        super().__init__(
            f"Checksum mismatch for {path}: expected sha256 {expected}, got {actual}"
        )


def sha256_of(path: Path, allowed_roots, chunk_size: int = 1 << 20) -> str:
    """Returns the lowercase hex sha256 digest of the file at `path`.

    `path` is resolved and checked against `allowed_roots` before it is
    ever opened; see common.safe_paths.require_within_allowed_roots.
    """
    resolved = safe_paths.require_within_allowed_roots(path, allowed_roots)
    digest = hashlib.sha256()
    with resolved.open("rb") as handle:
        for chunk in iter(lambda: handle.read(chunk_size), b""):
            digest.update(chunk)
    return digest.hexdigest()


def verify_checksum(path: Path, expected_sha256: str, allowed_roots) -> None:
    """Raises ChecksumMismatchError if `path`'s sha256 does not match.

    Comparison is case-insensitive; `expected_sha256` may be given in
    either case. `path` is validated against `allowed_roots` (see
    sha256_of) before it is opened.
    """
    actual = sha256_of(path, allowed_roots)
    if actual.lower() != expected_sha256.lower():
        raise ChecksumMismatchError(Path(path), expected_sha256.lower(), actual)
