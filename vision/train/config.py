"""The experiment config every training run reads: model, image size,
batch size, device, seed, and the wall-clock time limit. Confirmed
against the trial run's args.yaml and README.txt (yolo26n, imgsz 512,
~30s/epoch on Apple MPS, seed 0 there; this project fixes seed 42 for
every production experiment instead, per the plan's fairness rules).
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

DEFAULT_MODEL = "yolo26n.pt"
DEFAULT_IMGSZ = 512
DEFAULT_EPOCHS = 30
DEFAULT_BATCH = 16
DEFAULT_DEVICE = "mps"
DEFAULT_SEED = 42
DEFAULT_TIME_LIMIT_MINUTES = 30.0  # ~30s/epoch * 30 epochs, plus headroom


@dataclass(frozen=True)
class ExperimentConfig:
    """Training settings for one experiment.

    `model` names a pretrained checkpoint (e.g. "yolo26n.pt") or a model
    yaml; on resume, the trainer substitutes the experiment's own
    last.pt instead of this value (see train.trainer.resolve_model_source).
    """

    model: str = DEFAULT_MODEL
    imgsz: int = DEFAULT_IMGSZ
    epochs: int = DEFAULT_EPOCHS
    batch: int = DEFAULT_BATCH
    device: str = DEFAULT_DEVICE
    seed: int = DEFAULT_SEED
    deterministic: bool = True
    time_limit_minutes: float = DEFAULT_TIME_LIMIT_MINUTES
    # Any catalogue setting (vision/catalogue/experiments.json) that is not one of this
    # dataclass's own fields -- e.g. augmentation/optimizer/loss knobs like scale, fliplr,
    # lr0, box, freeze -- lands here instead of being silently dropped by from_dict, and is
    # passed straight through to Ultralytics' model.train(**extra) by the real train fn (see
    # train.trainer._real_train_fn). Keeps this project's fixed, named arguments explicit
    # while still letting the catalogue's full range of experiments actually take effect,
    # including the no-Tirion fallback path (fixer/fallback.ts), which writes the Planner's
    # settings straight into this config with no code change of its own.
    extra: dict = field(default_factory=dict)

    def with_seed(self, seed: int) -> "ExperimentConfig":
        """Returns a copy of this config with a different seed.

        Used by measure_noise.py to run the same configuration under two
        different seeds (42 and 43), since deterministic=True with the
        same seed can give a zero difference and would understate the
        real train-to-train noise floor.
        """
        return replace(self, seed=seed)

    def as_dict(self) -> dict:
        return {
            "model": self.model,
            "imgsz": self.imgsz,
            "epochs": self.epochs,
            "batch": self.batch,
            "device": self.device,
            "seed": self.seed,
            "deterministic": self.deterministic,
            "time_limit_minutes": self.time_limit_minutes,
            **self.extra,
        }

    _KNOWN_FIELDS = (
        "model",
        "imgsz",
        "epochs",
        "batch",
        "device",
        "seed",
        "deterministic",
        "time_limit_minutes",
    )

    @staticmethod
    def from_dict(data: dict) -> "ExperimentConfig":
        defaults = ExperimentConfig()
        extra = {
            key: value for key, value in data.items() if key not in ExperimentConfig._KNOWN_FIELDS
        }
        return ExperimentConfig(
            model=data.get("model", defaults.model),
            imgsz=data.get("imgsz", defaults.imgsz),
            epochs=data.get("epochs", defaults.epochs),
            batch=data.get("batch", defaults.batch),
            device=data.get("device", defaults.device),
            seed=data.get("seed", defaults.seed),
            deterministic=data.get("deterministic", defaults.deterministic),
            time_limit_minutes=data.get(
                "time_limit_minutes", defaults.time_limit_minutes
            ),
            extra=extra,
        )
