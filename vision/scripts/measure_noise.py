"""Measures the train-to-train noise floor: trains the baseline
configuration twice, under two DIFFERENT seeds (42 and 43), and records
the absolute val mAP50-95 delta between the two runs.

Two different seeds, not the same seed twice, because
`deterministic=True` with the same seed can give a zero difference and
would understate the real noise floor. The measured value is written
into champion.json as the floor `CHAMPION_MARGIN_MAP50_95` must exceed
(see assert_margin_exceeds_noise), so a too-small margin is caught
before any experiment can "win" on noise alone.

This milestone writes the module and its tests only: no real training
runs here. Every test passes a fake `train_fn`/`val_fn`; the real paths
(`train.trainer`'s and `eval.evaluate`'s own lazy Ultralytics imports)
run for real only in the manual smoke test (Milestone 7).
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Callable

from common import safe_paths
from common.stdout_guard import quiet_stdout
from eval.evaluate import ValFn, run_evaluation
from train.config import ExperimentConfig
from train.trainer import DownloadFn, TrainFn, train_experiment

SEED_A = 42
SEED_B = 43


class NoiseExceedsMarginError(ValueError):
    """Raised when CHAMPION_MARGIN_MAP50_95 does not exceed the measured
    noise floor: a margin at or below the noise floor could let pure
    train-to-train noise look like a genuine improvement.
    """


def measure_noise(
    config: ExperimentConfig,
    data_yaml_path: Path,
    work_dir: Path,
    allowed_roots,
    experiment_id_prefix: str = "noise-measurement",
    train_fn: TrainFn | None = None,
    val_fn: ValFn | None = None,
    download_fn: DownloadFn | None = None,
) -> dict:
    """Trains `config` under seeds 42 and 43 and returns the measured
    noise. See module docstring for why two different seeds are used.
    """
    results = {}
    for seed in (SEED_A, SEED_B):
        experiment_id = f"{experiment_id_prefix}-seed{seed}"
        train_summary = train_experiment(
            experiment_id=experiment_id,
            config=config.with_seed(seed),
            data_yaml_path=data_yaml_path,
            work_dir=work_dir,
            allowed_roots=allowed_roots,
            train_fn=train_fn,
            download_fn=download_fn,
        )
        eval_summary = run_evaluation(
            model_path=Path(train_summary["best_pt"]),
            data_yaml_path=data_yaml_path,
            work_dir=work_dir,
            run_id=experiment_id,
            allowed_roots=allowed_roots,
            device=config.device,
            split="val",
            val_fn=val_fn,
        )
        results[seed] = {
            "train": train_summary,
            "val_map50_95": eval_summary["overall"]["map50_95"],
        }

    noise_floor = abs(results[SEED_A]["val_map50_95"] - results[SEED_B]["val_map50_95"])

    return {
        "seed_a": SEED_A,
        "seed_b": SEED_B,
        "val_map50_95_seed_a": results[SEED_A]["val_map50_95"],
        "val_map50_95_seed_b": results[SEED_B]["val_map50_95"],
        "noise_floor_map50_95": noise_floor,
    }


def assert_margin_exceeds_noise(margin: float, noise_floor_map50_95: float) -> None:
    """Raises NoiseExceedsMarginError unless `margin` is strictly greater
    than `noise_floor_map50_95`.
    """
    if margin <= noise_floor_map50_95:
        raise NoiseExceedsMarginError(
            f"CHAMPION_MARGIN_MAP50_95 ({margin}) must be greater than the "
            f"measured noise floor ({noise_floor_map50_95}); a smaller or "
            "equal margin could let pure train-to-train noise look like a "
            "genuine improvement."
        )


def read_champion_json(path: Path) -> dict:
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def write_noise_to_champion_json(
    noise_result: dict, champion_json_path: Path, allowed_roots
) -> Path:
    """Merges `noise_result` into champion.json's noise fields, creating
    the file if it does not exist yet, and preserving every other key
    (set by later milestones) untouched.
    """
    resolved = safe_paths.require_within_allowed_roots(champion_json_path, allowed_roots)
    data = read_champion_json(resolved)
    data["noise_floor_map50_95"] = noise_result["noise_floor_map50_95"]
    data["noise_measurement"] = noise_result
    resolved.write_text(json.dumps(data, indent=2, sort_keys=True) + "\n", encoding="utf-8")
    return resolved


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: `python -m scripts.measure_noise`. Prints one
    JSON object to stdout, like every other vision/ tool script, and
    also writes the measurement into champion.json.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data-yaml", type=Path, required=True)
    parser.add_argument(
        "--work-dir", type=Path, default=os.environ.get("VISION_WORK_DIR")
    )
    parser.add_argument(
        "--champion-json",
        type=Path,
        default=safe_paths.REPO_CHAMPION_JSON,
    )
    parser.add_argument(
        "--margin",
        type=float,
        default=(
            float(os.environ["CHAMPION_MARGIN_MAP50_95"])
            if os.environ.get("CHAMPION_MARGIN_MAP50_95")
            else None
        ),
        help="If given (or CHAMPION_MARGIN_MAP50_95 is set), asserted to exceed the measured noise",
    )
    args = parser.parse_args(argv)

    if args.work_dir is None:
        parser.error("--work-dir or VISION_WORK_DIR is required")

    allowed_roots = safe_paths.default_allowed_roots()
    with quiet_stdout():  # catches noise from measure_noise's own train/val calls
        noise_result = measure_noise(
            config=ExperimentConfig(),
            data_yaml_path=args.data_yaml,
            work_dir=args.work_dir,
            allowed_roots=allowed_roots,
        )
    write_noise_to_champion_json(noise_result, args.champion_json, allowed_roots)

    if args.margin is not None:
        assert_margin_exceeds_noise(args.margin, noise_result["noise_floor_map50_95"])

    print(json.dumps(noise_result, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
