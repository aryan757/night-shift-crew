from __future__ import annotations

import json

import pytest

from common.safe_paths import PathEscapesAllowedRootsError
from scripts.measure_noise import (
    NoiseExceedsMarginError,
    SEED_A,
    SEED_B,
    assert_margin_exceeds_noise,
    main,
    measure_noise,
    write_noise_to_champion_json,
)
from train.config import ExperimentConfig


def _fake_train_fn(map_by_seed):
    def train_fn(*, model_source, resume, data_yaml_path, config, project_dir, experiment_id):
        weights_dir = project_dir / "weights"
        weights_dir.mkdir(parents=True, exist_ok=True)
        (weights_dir / "last.pt").write_bytes(b"fake-last")
        (weights_dir / "best.pt").write_bytes(b"fake-best")
        return {
            "save_dir": str(project_dir),
            "last_pt": str(weights_dir / "last.pt"),
            "best_pt": str(weights_dir / "best.pt"),
            "results_csv": str(project_dir / "results.csv"),
            "_seed": config.seed,  # smuggled through for the fake val_fn below
        }

    return train_fn


def _fake_val_fn(map_by_seed):
    def val_fn(*, model_path, data_yaml_path, split, device, output_dir):
        # The fake trainer writes "fake-last"/"fake-best" for every seed, so
        # recover which seed this model belongs to from its parent experiment
        # directory name, which train_experiment names after experiment_id.
        experiment_id = model_path.parent.parent.name
        seed = int(experiment_id.rsplit("seed", 1)[1])
        return {
            "overall": {
                "precision": 1.0,
                "recall": 1.0,
                "map50": 1.0,
                "map50_95": map_by_seed[seed],
            },
            "per_class": {},
        }

    return val_fn


def _fake_download_fn(model_name, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"fake-pretrained-weights")


def test_measure_noise_computes_the_absolute_delta_between_two_seeds(tmp_path):
    map_by_seed = {SEED_A: 0.50, SEED_B: 0.47}
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    work_dir = tmp_path / "work"

    result = measure_noise(
        config=ExperimentConfig(),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=_fake_train_fn(map_by_seed),
        val_fn=_fake_val_fn(map_by_seed),
        download_fn=_fake_download_fn,
    )

    assert result["seed_a"] == SEED_A
    assert result["seed_b"] == SEED_B
    assert result["val_map50_95_seed_a"] == 0.50
    assert result["val_map50_95_seed_b"] == 0.47
    assert result["noise_floor_map50_95"] == pytest.approx(0.03)


def test_measure_noise_uses_two_different_seeds_not_the_same_seed_twice(tmp_path):
    seen_seeds = []
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    work_dir = tmp_path / "work"

    def train_fn(*, model_source, resume, data_yaml_path, config, project_dir, experiment_id):
        seen_seeds.append(config.seed)
        weights_dir = project_dir / "weights"
        weights_dir.mkdir(parents=True, exist_ok=True)
        (weights_dir / "last.pt").write_bytes(b"x")
        (weights_dir / "best.pt").write_bytes(b"x")
        return {
            "save_dir": str(project_dir),
            "last_pt": str(weights_dir / "last.pt"),
            "best_pt": str(weights_dir / "best.pt"),
            "results_csv": str(project_dir / "results.csv"),
        }

    def val_fn(*, model_path, data_yaml_path, split, device, output_dir):
        return {"overall": {"precision": 0, "recall": 0, "map50": 0, "map50_95": 0.5}, "per_class": {}}

    measure_noise(
        config=ExperimentConfig(),
        data_yaml_path=data_yaml_path,
        work_dir=work_dir,
        allowed_roots=[tmp_path],
        train_fn=train_fn,
        val_fn=val_fn,
        download_fn=_fake_download_fn,
    )
    assert seen_seeds == [42, 43]
    assert len(set(seen_seeds)) == 2


def test_assert_margin_exceeds_noise_passes_when_margin_is_strictly_greater():
    assert_margin_exceeds_noise(margin=0.05, noise_floor_map50_95=0.03)  # no exception


def test_assert_margin_exceeds_noise_rejects_a_margin_equal_to_the_noise_floor():
    with pytest.raises(NoiseExceedsMarginError):
        assert_margin_exceeds_noise(margin=0.03, noise_floor_map50_95=0.03)


def test_assert_margin_exceeds_noise_rejects_a_margin_below_the_noise_floor():
    with pytest.raises(NoiseExceedsMarginError):
        assert_margin_exceeds_noise(margin=0.01, noise_floor_map50_95=0.03)


def test_write_noise_to_champion_json_creates_the_file_when_absent(tmp_path):
    champion_path = tmp_path / "champion.json"
    noise_result = {"seed_a": 42, "seed_b": 43, "noise_floor_map50_95": 0.02}

    write_noise_to_champion_json(noise_result, champion_path, allowed_roots=[tmp_path])

    data = json.loads(champion_path.read_text(encoding="utf-8"))
    assert data["noise_floor_map50_95"] == 0.02
    assert data["noise_measurement"] == noise_result


def test_write_noise_to_champion_json_preserves_other_existing_keys(tmp_path):
    champion_path = tmp_path / "champion.json"
    champion_path.write_text(json.dumps({"baseline_test_map50_95": 0.72, "best_experiment_id": "exp-001"}))

    write_noise_to_champion_json(
        {"noise_floor_map50_95": 0.02}, champion_path, allowed_roots=[tmp_path]
    )

    data = json.loads(champion_path.read_text(encoding="utf-8"))
    assert data["baseline_test_map50_95"] == 0.72
    assert data["best_experiment_id"] == "exp-001"
    assert data["noise_floor_map50_95"] == 0.02


def test_write_noise_to_champion_json_rejects_a_path_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    untrusted_champion_path = tmp_path / "champion.json"

    with pytest.raises(PathEscapesAllowedRootsError):
        write_noise_to_champion_json(
            {"noise_floor_map50_95": 0.02}, untrusted_champion_path, allowed_roots=[trusted]
        )
    assert not untrusted_champion_path.exists()


def test_main_errors_without_work_dir(monkeypatch, tmp_path):
    monkeypatch.delenv("VISION_WORK_DIR", raising=False)
    # Must not depend on CHAMPION_MARGIN_MAP50_95 being unset or numeric either: a real
    # .env's real value must never change which error this raises.
    monkeypatch.delenv("CHAMPION_MARGIN_MAP50_95", raising=False)
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    with pytest.raises(SystemExit) as excinfo:
        main(["--data-yaml", str(data_yaml_path)])
    assert excinfo.value.code == 2


def test_main_wires_arguments_writes_champion_json_and_prints_json(
    tmp_path, monkeypatch, capsys
):
    import scripts.measure_noise as measure_noise_module

    def fake_measure_noise(**kwargs):
        return {
            "seed_a": 42,
            "seed_b": 43,
            "val_map50_95_seed_a": 0.5,
            "val_map50_95_seed_b": 0.49,
            "noise_floor_map50_95": 0.01,
        }

    monkeypatch.setattr(measure_noise_module, "measure_noise", fake_measure_noise)
    # main() builds its own allowed_roots from env vars (default_allowed_roots());
    # put tmp_path under VISION_DATA_DIR so champion_path, also under tmp_path,
    # is allowed without needing champion.json at the real repo root. --margin is passed
    # explicitly below, so any real CHAMPION_MARGIN_MAP50_95 is overridden regardless, but
    # clear it too so this test's intent (the explicit --margin wins) is not accidental.
    monkeypatch.setenv("VISION_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("CHAMPION_MARGIN_MAP50_95", raising=False)

    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    champion_path = tmp_path / "champion.json"

    exit_code = main(
        [
            "--data-yaml",
            str(data_yaml_path),
            "--work-dir",
            str(tmp_path / "work"),
            "--champion-json",
            str(champion_path),
            "--margin",
            "0.05",
        ]
    )

    assert exit_code == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["noise_floor_map50_95"] == 0.01
    assert json.loads(champion_path.read_text())["noise_floor_map50_95"] == 0.01


def test_main_raises_when_the_margin_does_not_exceed_the_noise(tmp_path, monkeypatch):
    import scripts.measure_noise as measure_noise_module

    def fake_measure_noise(**kwargs):
        return {
            "seed_a": 42,
            "seed_b": 43,
            "val_map50_95_seed_a": 0.5,
            "val_map50_95_seed_b": 0.4,
            "noise_floor_map50_95": 0.1,
        }

    monkeypatch.setattr(measure_noise_module, "measure_noise", fake_measure_noise)
    monkeypatch.setenv("VISION_DATA_DIR", str(tmp_path))
    monkeypatch.delenv("CHAMPION_MARGIN_MAP50_95", raising=False)

    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    champion_path = tmp_path / "champion.json"

    with pytest.raises(NoiseExceedsMarginError):
        main(
            [
                "--data-yaml",
                str(data_yaml_path),
                "--work-dir",
                str(tmp_path / "work"),
                "--champion-json",
                str(champion_path),
                "--margin",
                "0.05",
            ]
        )


def test_main_stdout_is_exactly_one_json_object_even_when_measure_noise_prints_noise(
    tmp_path, monkeypatch, capsys
):
    import scripts.measure_noise as measure_noise_module

    def noisy_measure_noise(**kwargs):
        print("Downloading yolo26n.pt...")
        print("Epoch 1/30: loss=1.23")
        return {
            "seed_a": 42,
            "seed_b": 43,
            "val_map50_95_seed_a": 0.5,
            "val_map50_95_seed_b": 0.49,
            "noise_floor_map50_95": 0.01,
        }

    monkeypatch.setattr(measure_noise_module, "measure_noise", noisy_measure_noise)
    monkeypatch.setenv("VISION_DATA_DIR", str(tmp_path))
    # This test passes no --margin, so main()'s own default (which reads
    # CHAMPION_MARGIN_MAP50_95 straight from the environment) would otherwise pick up a
    # real .env's real margin -- and a real margin exceeding this test's fake 0.01 noise
    # floor is not guaranteed, so a real .env could make this test fail for a reason that
    # has nothing to do with what it actually checks (the stdout/stderr split). Not testing
    # the margin check here at all: clear it so main() applies no margin assertion.
    monkeypatch.delenv("CHAMPION_MARGIN_MAP50_95", raising=False)

    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    champion_path = tmp_path / "champion.json"

    exit_code = main(
        [
            "--data-yaml",
            str(data_yaml_path),
            "--work-dir",
            str(tmp_path / "work"),
            "--champion-json",
            str(champion_path),
        ]
    )

    assert exit_code == 0
    captured = capsys.readouterr()
    printed = json.loads(captured.out)
    assert printed["noise_floor_map50_95"] == 0.01
    assert "Downloading" not in captured.out
    assert "Downloading" in captured.err
