from __future__ import annotations

import pytest

from dataprep.checksums import ChecksumMismatchError, sha256_of, verify_checksum


def test_sha256_of_matches_a_known_digest(tmp_path):
    path = tmp_path / "data.bin"
    path.write_bytes(b"night shift")
    # sha256("night shift") computed independently of this module, via
    # Python's hashlib directly, so the test does not just re-derive the
    # function's own output.
    import hashlib

    expected = hashlib.sha256(b"night shift").hexdigest()
    assert sha256_of(path) == expected


def test_verify_checksum_passes_silently_on_a_match(tmp_path):
    path = tmp_path / "data.bin"
    path.write_bytes(b"abc")
    digest = sha256_of(path)
    verify_checksum(path, digest)  # no exception
    verify_checksum(path, digest.upper())  # case-insensitive


def test_verify_checksum_raises_clearly_on_a_mismatch(tmp_path):
    path = tmp_path / "data.bin"
    path.write_bytes(b"abc")
    with pytest.raises(ChecksumMismatchError) as excinfo:
        verify_checksum(path, "0" * 64)
    assert str(path) in str(excinfo.value)
    assert "0" * 64 in str(excinfo.value)
