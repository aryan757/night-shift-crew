"""Regression test for the real-rehearsal bug (runs/rehearsal-1): the whole
pytest suite must pass when every .env-style variable is set to a
real-looking value, not just when the suite's own CI environment happens to
leave them unset or small. This spawns the real test suite as a subprocess
(not in-process) specifically so no already-isolated monkeypatch from
another test can mask a test that is NOT isolated -- every test's own
isolation (or lack of it) is exercised exactly as a real `.env`-loaded shift
would exercise it.
"""

from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import pytest

VISION_ROOT = Path(__file__).resolve().parents[1]

# Guards against infinite recursion: the subprocess this test spawns runs the WHOLE suite
# again, which would include this very test file. Setting this env var only for that
# subprocess, and skipping immediately when it is set, keeps this to exactly one extra
# process depth.
_RECURSION_GUARD_ENV = "NSV_SKIP_ENV_ISOLATION_TEST"


@pytest.mark.skipif(
    os.environ.get(_RECURSION_GUARD_ENV) == "1",
    reason="running inside the subprocess this test itself spawns; skip to avoid infinite recursion",
)
def test_suite_passes_with_real_looking_env_values_set(tmp_path):
    # Real-looking values for every .env variable this project's Python code reads
    # (src/config/env.ts's and bins.ts's TypeScript equivalents are not in play here --
    # this is purely about what vision/'s own os.environ.get()/os.environ[] calls see).
    # CHAMPION_MARGIN_MAP50_95=0.01 is deliberately the exact value that broke
    # test_main_stdout_is_exactly_one_json_object_even_when_measure_noise_prints_noise before
    # this fix (that test's fake noise floor is also 0.01: margin <= noise used to raise).
    env = {
        **os.environ,
        _RECURSION_GUARD_ENV: "1",
        "CHAMPION_MARGIN_MAP50_95": "0.01",
        "VISION_WORK_DIR": str(tmp_path / "real-work-dir"),
        "VISION_DATA_DIR": str(tmp_path / "real-data-dir"),
        "BUSI_ZIP_PATH": str(tmp_path / "real-busi.zip"),
        "BUSI_XLSX_PATH": str(tmp_path / "real-patient-infos.xlsx"),
    }

    result = subprocess.run(
        [sys.executable, "-m", "pytest", "-q"],
        cwd=VISION_ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=120,
    )

    assert result.returncode == 0, (
        "the suite must pass with real-looking .env values set, not just when they are "
        f"unset:\nstdout:\n{result.stdout}\nstderr:\n{result.stderr}"
    )
