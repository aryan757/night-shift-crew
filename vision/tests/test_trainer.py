from __future__ import annotations

import json

import pytest

from common.safe_paths import PathEscapesAllowedRootsError
from train.config import ExperimentConfig
from train.trainer import (
    best_checkpoint_path,
    experiment_dir,
    last_checkpoint_path,
    main,
    resolve_model_source,
    results_csv_path,
    train_experiment,
)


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

    summary = train_experiment(
        experiment_id="exp-001",
        config=ExperimentConfig(epochs=5),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=_fake_train_fn(calls),
    )

    assert len(calls) == 1
    assert calls[0]["resume"] is False
    assert calls[0]["config"]["epochs"] == 5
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

    train_experiment(
        experiment_id="exp-002",
        config=ExperimentConfig(),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=train_fn,
    )
    summary = train_experiment(
        experiment_id="exp-002",
        config=ExperimentConfig(),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=train_fn,
    )

    assert len(calls) == 2
    assert calls[1]["resume"] is True
    assert calls[1]["model_source"].endswith("last.pt")
    assert summary["resumed"] is True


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
