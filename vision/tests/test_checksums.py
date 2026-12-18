from __future__ import annotations

import pytest

from common.safe_paths import PathEscapesAllowedRootsError
from dataprep.checksums import ChecksumMismatchError, sha256_of, verify_checksum


def test_sha256_of_matches_a_known_digest(tmp_path):
    path = tmp_path / "data.bin"
    path.write_bytes(b"night shift")
    # sha256("night shift") computed independently of this module, via
    # Python's hashlib directly, so the test does not just re-derive the
    # function's own output.
    import hashlib

    expected = hashlib.sha256(b"night shift").hexdigest()
    assert sha256_of(path, allowed_roots=[tmp_path]) == expected


def test_verify_checksum_passes_silently_on_a_match(tmp_path):
    path = tmp_path / "data.bin"
    path.write_bytes(b"abc")
    digest = sha256_of(path, allowed_roots=[tmp_path])
    verify_checksum(path, digest, allowed_roots=[tmp_path])  # no exception
    verify_checksum(path, digest.upper(), allowed_roots=[tmp_path])  # case-insensitive


def test_verify_checksum_raises_clearly_on_a_mismatch(tmp_path):
    path = tmp_path / "data.bin"
    path.write_bytes(b"abc")
    with pytest.raises(ChecksumMismatchError) as excinfo:
        verify_checksum(path, "0" * 64, allowed_roots=[tmp_path])
    assert str(path) in str(excinfo.value)
    assert "0" * 64 in str(excinfo.value)


def test_sha256_of_rejects_a_path_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    outside = tmp_path / "outside" / "data.bin"
    outside.parent.mkdir()
    outside.write_bytes(b"abc")

    with pytest.raises(PathEscapesAllowedRootsError):
        sha256_of(outside, allowed_roots=[trusted])


def test_sha256_of_rejects_a_dot_dot_path_that_escapes_the_allowed_root(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    secret = tmp_path / "secret.bin"
    secret.write_bytes(b"abc")

    escaping_path = trusted / ".." / "secret.bin"
    with pytest.raises(PathEscapesAllowedRootsError):
        sha256_of(escaping_path, allowed_roots=[trusted])


def test_verify_checksum_rejects_a_path_outside_the_allowed_roots_before_opening_it(
    tmp_path,
):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    outside = tmp_path / "outside.bin"
    outside.write_bytes(b"abc")

    with pytest.raises(PathEscapesAllowedRootsError):
        verify_checksum(outside, "0" * 64, allowed_roots=[trusted])
