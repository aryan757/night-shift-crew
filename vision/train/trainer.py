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
import time as time_module
from pathlib import Path
from typing import Callable

from common import safe_paths
from common.stdout_guard import quiet_stdout

from . import weights as weights_module
from .config import ExperimentConfig

TrainFn = Callable[..., dict]
DownloadFn = weights_module.DownloadFn


class TimeLimitGuard:
    """Enforces `time_limit_minutes` as a safety cap via Ultralytics
    training callbacks, not Ultralytics' own `time` training argument.

    A real smoke run found that Ultralytics 8.4.247's `time` argument
    *overrides* `epochs` rather than merely capping it: a run given
    epochs=2, time=0.025h (90s) trained 7 epochs, not 2. `epochs` must
    stay the number of epochs actually requested, so this project never
    passes `time=` to `model.train()`; instead this guard registers on
    `on_train_start` and `on_train_epoch_end`, and sets `trainer.stop =
    True` once wall-clock time since `on_train_start` exceeds the
    limit, exactly like Ultralytics' own early-stopping mechanism
    (`EarlyStopping` also sets `trainer.stop`).
    """

    def __init__(
        self,
        limit_minutes: float,
        clock: Callable[[], float] = time_module.monotonic,
    ) -> None:
        self.limit_seconds = max(0.0, limit_minutes) * 60.0
        self.clock = clock
        self.start_time: float | None = None
        self.hit = False

    def on_train_start(self, trainer) -> None:
        self.start_time = self.clock()

    def on_train_epoch_end(self, trainer) -> None:
        if self.start_time is None:
            # on_train_start was never fired before this callback; start
            # the clock now rather than treat the limit as already hit.
            self.start_time = self.clock()
            return
        elapsed = self.clock() - self.start_time
        if elapsed >= self.limit_seconds:
            trainer.stop = True
            self.hit = True

    def register(self, model) -> None:
        model.add_callback("on_train_start", self.on_train_start)
        model.add_callback("on_train_epoch_end", self.on_train_epoch_end)


class _FakeTrainer:
    """A minimal stand-in for Ultralytics' BaseTrainer, for unit-testing
    TimeLimitGuard's callback logic without Ultralytics installed: it
    only needs the one attribute the guard reads and sets.
    """

    def __init__(self) -> None:
        self.stop = False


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

    Never passes Ultralytics' own `time` argument (see TimeLimitGuard's
    docstring for why); `epochs` is the number of epochs actually
    requested, and `config.time_limit_minutes` is enforced only as a
    safety cap via the callback-based TimeLimitGuard.
    """
    from ultralytics import YOLO  # local import: keeps this module torch-free

    with quiet_stdout():  # Ultralytics prints its own logs straight to stdout
        model = YOLO(model_source)
        guard = TimeLimitGuard(config.time_limit_minutes)
        guard.register(model)

        results = model.train(
            data=str(data_yaml_path),
            imgsz=config.imgsz,
            epochs=config.epochs,
            batch=config.batch,
            device=config.device,
            seed=config.seed,
            deterministic=config.deterministic,
            project=str(project_dir.parent),
            name=project_dir.name,
            exist_ok=True,
            resume=resume,
            # Any catalogue setting beyond this project's own fixed fields (augmentation,
            # optimizer, loss-weight or freeze knobs) is passed straight through here; see
            # ExperimentConfig.extra's docstring.
            **config.extra,
        )
    save_dir = Path(results.save_dir)
    return {
        "save_dir": str(save_dir),
        "last_pt": str(save_dir / "weights" / "last.pt"),
        "best_pt": str(save_dir / "weights" / "best.pt"),
        "results_csv": str(save_dir / "results.csv"),
        "time_limit_hit": guard.hit,
    }


def train_experiment(
    experiment_id: str,
    config: ExperimentConfig,
    data_yaml_path: Path,
    work_dir: Path,
    allowed_roots,
    train_fn: TrainFn | None = None,
    download_fn: DownloadFn | None = None,
) -> dict:
    """Trains (or resumes) one experiment and returns a summary dict.

    `work_dir` and `data_yaml_path` are validated against `allowed_roots`
    before training starts; see common.safe_paths.require_within_allowed_roots.
    `train_fn` defaults to the real Ultralytics call
    (`_real_train_fn`); tests always pass a fake, so no test here needs
    torch/ultralytics or a GPU. `download_fn` is forwarded to
    weights.resolve_weights_path on a fresh (non-resumed) run only; see
    its own docstring.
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
    if not resumed:
        # A fresh run names a pretrained checkpoint by its bare name
        # (e.g. "yolo26n.pt"); resolve it to an absolute path under
        # VISION_WORK_DIR/weights/ before Ultralytics ever sees it, so
        # it never depends on Ultralytics' own global settings or the
        # current working directory (see weights.resolve_weights_path).
        model_source = str(
            weights_module.resolve_weights_path(
                model_source, resolved_work_dir, allowed_roots, download_fn=download_fn
            )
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

    with quiet_stdout():  # catches noise from train_experiment's own call too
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
