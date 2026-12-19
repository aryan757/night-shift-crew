from __future__ import annotations

import sys

from common.stdout_guard import quiet_stdout


def test_quiet_stdout_redirects_prints_to_stderr(capsys):
    with quiet_stdout():
        print("noisy line")
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "noisy line" in captured.err


def test_quiet_stdout_restores_stdout_on_exit(capsys):
    original_stdout = sys.stdout
    with quiet_stdout():
        assert sys.stdout is not original_stdout
    assert sys.stdout is original_stdout
    print("after the block")
    captured = capsys.readouterr()
    assert "after the block" in captured.out


def test_quiet_stdout_restores_stdout_even_when_the_block_raises(capsys):
    original_stdout = sys.stdout
    try:
        with quiet_stdout():
            print("noisy before the error")
            raise RuntimeError("boom")
    except RuntimeError:
        pass
    assert sys.stdout is original_stdout
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "noisy before the error" in captured.err


def test_quiet_stdout_nests_safely(capsys):
    with quiet_stdout():
        with quiet_stdout():
            print("doubly redirected")
    captured = capsys.readouterr()
    assert captured.out == ""
    assert "doubly redirected" in captured.err
