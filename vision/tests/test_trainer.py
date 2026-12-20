from __future__ import annotations

import json

import pytest

from common.safe_paths import PathEscapesAllowedRootsError
from train.config import ExperimentConfig
from train.trainer import (
    TimeLimitGuard,
    _FakeTrainer,
    best_checkpoint_path,
    experiment_dir,
    last_checkpoint_path,
    main,
    resolve_model_source,
    results_csv_path,
    train_experiment,
)
from train.weights import weights_dir as weights_dir_path


def _fake_download_fn(calls):
    def download_fn(model_name, target):
        calls.append(model_name)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(b"fake-pretrained-weights")

    return download_fn


def _fake_train_fn(calls):
    def train_fn(*, model_source, resume, data_yaml_path, config, project_dir, experiment_id):
        calls.append(
            {
                "model_source": model_source,
                "resume": resume,
                "data_yaml_path": str(data_yaml_path),
                "config": config.as_dict(),
                "experiment_id": experiment_id,
            }
        )
        weights_dir = project_dir / "weights"
        weights_dir.mkdir(parents=True, exist_ok=True)
        (weights_dir / "last.pt").write_bytes(b"fake-last")
        (weights_dir / "best.pt").write_bytes(b"fake-best")
        (project_dir / "results.csv").write_text("epoch,map50_95\n1,0.1\n")
        return {
            "save_dir": str(project_dir),
            "last_pt": str(weights_dir / "last.pt"),
            "best_pt": str(weights_dir / "best.pt"),
            "results_csv": str(project_dir / "results.csv"),
        }

    return train_fn


def test_resolve_model_source_starts_fresh_when_no_checkpoint_exists(tmp_path):
    config = ExperimentConfig()
    model_source, resumed = resolve_model_source(config, tmp_path, "exp-001")
    assert model_source == config.model
    assert resumed is False


def test_resolve_model_source_resumes_from_last_pt_when_present(tmp_path):
    config = ExperimentConfig()
    last_pt = last_checkpoint_path(tmp_path, "exp-001")
    last_pt.parent.mkdir(parents=True)
    last_pt.write_bytes(b"checkpoint")

    model_source, resumed = resolve_model_source(config, tmp_path, "exp-001")
    assert model_source == str(last_pt)
    assert resumed is True


def test_train_experiment_runs_fresh_and_returns_a_summary(tmp_path):
    calls = []
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    work_dir = tmp_path / "work"

    download_calls = []
    summary = train_experiment(
        experiment_id="exp-001",
        config=ExperimentConfig(epochs=5),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=_fake_train_fn(calls),
        download_fn=_fake_download_fn(download_calls),
    )

    assert len(calls) == 1
    assert calls[0]["resume"] is False
    assert calls[0]["config"]["epochs"] == 5
    # The pretrained weight was resolved to an absolute path under
    # VISION_WORK_DIR/weights/, downloaded there (not the current
    # directory, and not wherever Ultralytics' own global settings
    # might otherwise point).
    assert download_calls == [ExperimentConfig().model]
    assert calls[0]["model_source"] == str(weights_dir_path(work_dir) / ExperimentConfig().model)
    assert summary["experiment_id"] == "exp-001"
    assert summary["resumed"] is False
    assert summary["last_pt"].endswith("last.pt")
    assert last_checkpoint_path(work_dir, "exp-001").exists()


def test_train_experiment_resumes_on_a_second_call_for_the_same_experiment(tmp_path):
    calls = []
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    work_dir = tmp_path / "work"
    train_fn = _fake_train_fn(calls)
    download_fn = _fake_download_fn([])

    train_experiment(
        experiment_id="exp-002",
        config=ExperimentConfig(),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=train_fn,
        download_fn=download_fn,
    )
    summary = train_experiment(
        experiment_id="exp-002",
        config=ExperimentConfig(),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=train_fn,
        download_fn=download_fn,
    )

    assert len(calls) == 2
    assert calls[1]["resume"] is True
    assert calls[1]["model_source"].endswith("last.pt")
    assert summary["resumed"] is True


def test_experiment_config_round_trips_unknown_catalogue_keys_as_extra():
    # A catalogue entry's settings (e.g. augment_flip's "fliplr") have no field of their own
    # on ExperimentConfig; from_dict must bucket them into `extra` rather than drop them, and
    # as_dict must surface them back out, so the no-Tirion fallback path (which writes the
    # Planner's settings straight into this config with no code change) still reaches
    # Ultralytics' model.train(**extra).
    config = ExperimentConfig.from_dict({"epochs": 7, "fliplr": 0.5, "lr0": 0.02})
    assert config.epochs == 7
    assert config.extra == {"fliplr": 0.5, "lr0": 0.02}
    as_dict = config.as_dict()
    assert as_dict["epochs"] == 7
    assert as_dict["fliplr"] == 0.5
    assert as_dict["lr0"] == 0.02


def test_experiment_config_from_dict_defaults_extra_to_empty():
    config = ExperimentConfig.from_dict({"epochs": 3})
    assert config.extra == {}
    assert "fliplr" not in config.as_dict()


def test_train_experiment_passes_extra_kwargs_through_to_the_train_fn(tmp_path):
    calls = []
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    work_dir = tmp_path / "work"

    train_experiment(
        experiment_id="exp-003",
        config=ExperimentConfig.from_dict({"epochs": 2, "fliplr": 0.5}),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=_fake_train_fn(calls),
        download_fn=_fake_download_fn([]),
    )

    assert calls[0]["config"]["fliplr"] == 0.5


def test_train_experiment_rejects_a_work_dir_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    data_yaml_path = trusted / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    untrusted_work_dir = tmp_path / "untrusted"

    with pytest.raises(PathEscapesAllowedRootsError):
        train_experiment(
            experiment_id="exp-003",
            config=ExperimentConfig(),
            data_yaml_path=data_yaml_path,
            work_dir=untrusted_work_dir,
            allowed_roots=[trusted],
            train_fn=_fake_train_fn([]),
        )
    assert not untrusted_work_dir.exists()


def test_train_experiment_rejects_a_data_yaml_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    work_dir = trusted / "work"
    untrusted_data_yaml = tmp_path / "data.yaml"
    untrusted_data_yaml.write_text("path: x\n")

    with pytest.raises(PathEscapesAllowedRootsError):
        train_experiment(
            experiment_id="exp-004",
            config=ExperimentConfig(),
            data_yaml_path=untrusted_data_yaml,
            work_dir=work_dir,
            allowed_roots=[trusted],
            train_fn=_fake_train_fn([]),
        )


def test_time_limit_guard_stops_training_once_the_limit_is_exceeded():
    clock_values = iter([0.0, 10.0, 25.0])  # on_train_start, epoch 1, epoch 2
    guard = TimeLimitGuard(limit_minutes=20.0 / 60.0, clock=lambda: next(clock_values))
    trainer = _FakeTrainer()

    guard.on_train_start(trainer)
    assert trainer.stop is False
    assert guard.hit is False

    guard.on_train_epoch_end(trainer)  # elapsed 10s < 20s limit
    assert trainer.stop is False
    assert guard.hit is False

    guard.on_train_epoch_end(trainer)  # elapsed 25s >= 20s limit
    assert trainer.stop is True
    assert guard.hit is True


def test_time_limit_guard_does_not_stop_training_within_the_limit():
    clock_values = iter([0.0, 5.0, 10.0, 15.0])
    guard = TimeLimitGuard(limit_minutes=1.0, clock=lambda: next(clock_values))
    trainer = _FakeTrainer()

    guard.on_train_start(trainer)
    for _ in range(3):
        guard.on_train_epoch_end(trainer)

    assert trainer.stop is False
    assert guard.hit is False


def test_time_limit_guard_starts_its_own_clock_if_on_train_start_never_fired():
    # Some callers might only register on_train_epoch_end; the guard must
    # not treat a missing on_train_start as an already-expired limit.
    clock_values = iter([100.0, 100.0])
    guard = TimeLimitGuard(limit_minutes=1.0, clock=lambda: next(clock_values))
    trainer = _FakeTrainer()

    guard.on_train_epoch_end(trainer)
    assert trainer.stop is False
    assert guard.hit is False


def test_time_limit_guard_register_adds_both_callbacks():
    class _FakeModel:
        def __init__(self):
            self.registered = {}

        def add_callback(self, event, func):
            self.registered[event] = func

    guard = TimeLimitGuard(limit_minutes=1.0)
    model = _FakeModel()
    guard.register(model)

    assert model.registered["on_train_start"] == guard.on_train_start
    assert model.registered["on_train_epoch_end"] == guard.on_train_epoch_end


def test_path_helpers_build_consistent_paths(tmp_path):
    exp_dir = experiment_dir(tmp_path, "exp-005")
    assert last_checkpoint_path(tmp_path, "exp-005") == exp_dir / "weights" / "last.pt"
    assert best_checkpoint_path(tmp_path, "exp-005") == exp_dir / "weights" / "best.pt"
    assert results_csv_path(tmp_path, "exp-005") == exp_dir / "results.csv"


def test_main_errors_without_work_dir(monkeypatch, tmp_path):
    monkeypatch.delenv("VISION_WORK_DIR", raising=False)
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    with pytest.raises(SystemExit) as excinfo:
        main(["--experiment-id", "exp-006", "--data-yaml", str(data_yaml_path)])
    assert excinfo.value.code == 2


def test_main_wires_arguments_through_to_train_experiment_and_prints_json(
    tmp_path, monkeypatch, capsys
):
    # main() always runs the real train_fn unless overridden; exercise its
    # argument-wiring only by monkeypatching train_experiment itself, since
    # no test in this milestone runs real Ultralytics training.
    import train.trainer as trainer_module

    captured = {}

    def fake_train_experiment(**kwargs):
        captured.update(kwargs)
        return {"experiment_id": kwargs["experiment_id"], "resumed": False}

    monkeypatch.setattr(trainer_module, "train_experiment", fake_train_experiment)

    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    config_path = tmp_path / "config.json"
    config_path.write_text(json.dumps({"epochs": 7}))

    exit_code = main(
        [
            "--experiment-id",
            "exp-007",
            "--data-yaml",
            str(data_yaml_path),
            "--work-dir",
            str(tmp_path / "work"),
            "--config",
            str(config_path),
        ]
    )

    assert exit_code == 0
    assert captured["experiment_id"] == "exp-007"
    assert captured["config"].epochs == 7
    printed = json.loads(capsys.readouterr().out)
    assert printed["experiment_id"] == "exp-007"


def test_main_stdout_is_exactly_one_json_object_even_when_train_experiment_prints_noise(
    tmp_path, monkeypatch, capsys
):
    # Regression: a real smoke run found Ultralytics prints its own
    # download/progress/training logs straight to stdout, which would
    # corrupt the one-JSON-object-on-stdout contract the TypeScript tool
    # step relies on (it JSON.parse()s stdout). Simulate that by having
    # the (fake, substituted) train_experiment print noise to stdout
    # itself, and assert main()'s own stdout still parses as exactly one
    # JSON object.
    import train.trainer as trainer_module

    def noisy_train_experiment(**kwargs):
        print("Downloading yolo26n.pt...")
        print("Epoch 1/30: loss=1.23")
        return {"experiment_id": kwargs["experiment_id"], "resumed": False}

    monkeypatch.setattr(trainer_module, "train_experiment", noisy_train_experiment)

    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    exit_code = main(
        [
            "--experiment-id",
            "exp-noisy",
            "--data-yaml",
            str(data_yaml_path),
            "--work-dir",
            str(tmp_path / "work"),
        ]
    )

    assert exit_code == 0
    captured = capsys.readouterr()
    printed = json.loads(captured.out)  # the whole of stdout must be one JSON value
    assert printed["experiment_id"] == "exp-noisy"
    # None of the noise lines leaked into stdout; they went to stderr.
    assert "Downloading" not in captured.out
    assert "Epoch 1/30" not in captured.out
    assert "Downloading" in captured.err
    assert "Epoch 1/30" in captured.err
