"""Runs one experiment's training, resuming from its own last.pt on restart.

The real Ultralytics call is made only by `_real_train_fn`, imported
lazily (inside the function body, not at module import time) so this
module — and every test that injects a fake `train_fn` — never requires
torch/ultralytics to be installed. CI's python-test job installs no
torch/ultralytics; only a manual, human-run smoke test (Milestone 7)
exercises the real path.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Callable

from common import safe_paths

from .config import ExperimentConfig

TrainFn = Callable[..., dict]


def experiment_dir(work_dir: Path, experiment_id: str) -> Path:
    return Path(work_dir) / "experiments" / experiment_id


def last_checkpoint_path(work_dir: Path, experiment_id: str) -> Path:
    return experiment_dir(work_dir, experiment_id) / "weights" / "last.pt"


def best_checkpoint_path(work_dir: Path, experiment_id: str) -> Path:
    return experiment_dir(work_dir, experiment_id) / "weights" / "best.pt"


def results_csv_path(work_dir: Path, experiment_id: str) -> Path:
    return experiment_dir(work_dir, experiment_id) / "results.csv"


def resolve_model_source(
    config: ExperimentConfig, work_dir: Path, experiment_id: str
) -> tuple[str, bool]:
    """Picks the model argument and whether this run resumes.

    If this experiment already has a last.pt (a previous attempt was
    killed or stopped partway through), training resumes from it with
    Ultralytics' own `resume=True`, which reads the checkpoint's saved
    epoch, optimizer state and training args and continues from there —
    config.epochs/imgsz/etc. are not re-applied on a resume, by
    Ultralytics' own design. Otherwise training starts fresh from
    `config.model` (a pretrained checkpoint name or a model yaml).
    """
    last_pt = last_checkpoint_path(work_dir, experiment_id)
    if last_pt.exists():
        return str(last_pt), True
    return config.model, False


def _real_train_fn(
    *,
    model_source: str,
    resume: bool,
    data_yaml_path: Path,
    config: ExperimentConfig,
    project_dir: Path,
    experiment_id: str,
) -> dict:
    """Runs one real Ultralytics training call. Not exercised by any
    automated test in this milestone: see the manual smoke test
    (Milestone 7) for the one place this runs for real.
    """
    from ultralytics import YOLO  # local import: keeps this module torch-free

    model = YOLO(model_source)
    results = model.train(
        data=str(data_yaml_path),
        imgsz=config.imgsz,
        epochs=config.epochs,
        batch=config.batch,
        device=config.device,
        seed=config.seed,
        deterministic=config.deterministic,
        time=config.time_limit_minutes / 60.0,  # Ultralytics' `time` is hours
        project=str(project_dir.parent),
        name=project_dir.name,
        exist_ok=True,
        resume=resume,
    )
    save_dir = Path(results.save_dir)
    return {
        "save_dir": str(save_dir),
        "last_pt": str(save_dir / "weights" / "last.pt"),
        "best_pt": str(save_dir / "weights" / "best.pt"),
        "results_csv": str(save_dir / "results.csv"),
    }


def train_experiment(
    experiment_id: str,
    config: ExperimentConfig,
    data_yaml_path: Path,
    work_dir: Path,
    allowed_roots,
    train_fn: TrainFn | None = None,
) -> dict:
    """Trains (or resumes) one experiment and returns a summary dict.

    `work_dir` and `data_yaml_path` are validated against `allowed_roots`
    before training starts; see common.safe_paths.require_within_allowed_roots.
    `train_fn` defaults to the real Ultralytics call
    (`_real_train_fn`); tests always pass a fake, so no test here needs
    torch/ultralytics or a GPU.
    """
    resolved_work_dir = safe_paths.require_within_allowed_roots(work_dir, allowed_roots)
    resolved_data_yaml = safe_paths.require_within_allowed_roots(
        data_yaml_path, allowed_roots
    )

    project_dir = experiment_dir(resolved_work_dir, experiment_id)
    project_dir.parent.mkdir(parents=True, exist_ok=True)

    model_source, resumed = resolve_model_source(
        config, resolved_work_dir, experiment_id
    )

    run = train_fn or _real_train_fn
    result = run(
        model_source=model_source,
        resume=resumed,
        data_yaml_path=resolved_data_yaml,
        config=config,
        project_dir=project_dir,
        experiment_id=experiment_id,
    )

    return {
        "experiment_id": experiment_id,
        "resumed": resumed,
        "model_source": model_source,
        "config": config.as_dict(),
        **result,
    }


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: `python -m train.trainer`, invoked by the
    TypeScript Trainer tool step as a subprocess. Prints one JSON object
    to stdout, like every other vision/ tool script.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--experiment-id", required=True)
    parser.add_argument("--data-yaml", type=Path, required=True)
    parser.add_argument(
        "--work-dir", type=Path, default=os.environ.get("VISION_WORK_DIR")
    )
    parser.add_argument(
        "--config",
        type=Path,
        default=None,
        help="Path to a JSON experiment config; defaults when omitted",
    )
    args = parser.parse_args(argv)

    if args.work_dir is None:
        parser.error("--work-dir or VISION_WORK_DIR is required")

    config = ExperimentConfig()
    if args.config is not None:
        config = ExperimentConfig.from_dict(
            json.loads(args.config.read_text(encoding="utf-8"))
        )

    from common.safe_paths import default_allowed_roots

    summary = train_experiment(
        experiment_id=args.experiment_id,
        config=config,
        data_yaml_path=args.data_yaml,
        work_dir=args.work_dir,
        allowed_roots=default_allowed_roots(),
    )
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
