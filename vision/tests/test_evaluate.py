from __future__ import annotations

import json

import pytest

from common.safe_paths import PathEscapesAllowedRootsError
from eval.evaluate import adapt_metrics, main, run_evaluation


class _FakeMetrics:
    """Mimics just enough of ultralytics.utils.metrics.DetMetrics for
    adapt_metrics: mean_results(), class_result(i), ap_class_index.
    """

    def __init__(self, mean, per_class, present):
        self._mean = mean
        self._per_class = per_class
        self.ap_class_index = present

    def mean_results(self):
        return self._mean

    def class_result(self, i):
        return self._per_class[i]


def test_adapt_metrics_reports_genuine_different_per_class_values():
    # The trial's bug: both classes reported the same mAP50-95 (0.497).
    # A correct adapter must keep benign and malignant distinct.
    metrics = _FakeMetrics(
        mean=(0.651, 0.662, 0.721, 0.497),
        per_class={0: (0.70, 0.70, 0.752, 0.55), 1: (0.60, 0.62, 0.689, 0.44)},
        present=[0, 1],
    )
    result = adapt_metrics(metrics.mean_results(), metrics.class_result, metrics.ap_class_index)

    assert result["overall"] == {
        "precision": 0.651,
        "recall": 0.662,
        "map50": 0.721,
        "map50_95": 0.497,
    }
    assert result["per_class"]["0"]["map50_95"] == 0.55
    assert result["per_class"]["1"]["map50_95"] == 0.44
    assert result["per_class"]["0"]["map50_95"] != result["per_class"]["1"]["map50_95"]
    assert result["per_class"]["0"]["map50"] == 0.752
    assert result["per_class"]["1"]["map50"] == 0.689


def test_adapt_metrics_reports_none_not_the_overall_mean_for_an_absent_class():
    # Only class 0 had ground-truth instances in this split; class 1
    # must be reported as having no data, never silently filled with
    # the overall mean (the bug this module exists to avoid).
    metrics = _FakeMetrics(
        mean=(0.8, 0.8, 0.9, 0.6),
        per_class={0: (0.8, 0.8, 0.9, 0.6)},
        present=[0],
    )
    result = adapt_metrics(metrics.mean_results(), metrics.class_result, metrics.ap_class_index)

    assert result["per_class"]["0"]["map50_95"] == 0.6
    assert result["per_class"]["1"] == {
        "precision": None,
        "recall": None,
        "map50": None,
        "map50_95": None,
    }


def test_run_evaluation_defaults_to_val_split(tmp_path):
    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    seen_splits = []

    def fake_val_fn(*, model_path, data_yaml_path, split, device, output_dir):
        seen_splits.append(split)
        return {"overall": {"precision": 1, "recall": 1, "map50": 1, "map50_95": 1}, "per_class": {}}

    result = run_evaluation(
        model_path=model_path,
        data_yaml_path=data_yaml_path,
        work_dir=tmp_path,
        run_id="exp-001",
        allowed_roots=[tmp_path],
        val_fn=fake_val_fn,
    )
    assert seen_splits == ["val"]
    assert result["split"] == "val"


def test_run_evaluation_passes_an_explicit_device_and_output_dir_under_work_dir(
    tmp_path,
):
    # Regression: evaluation must never depend on Ultralytics' own global
    # settings (on the machine this was smoke tested on, those pointed
    # at an unrelated project's folder) for either the device or where
    # its output is written.
    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    seen = {}

    def fake_val_fn(*, model_path, data_yaml_path, split, device, output_dir):
        seen["device"] = device
        seen["output_dir"] = output_dir
        return {"overall": {}, "per_class": {}}

    result = run_evaluation(
        model_path=model_path,
        data_yaml_path=data_yaml_path,
        work_dir=tmp_path,
        run_id="exp-005",
        allowed_roots=[tmp_path],
        device="cpu",
        val_fn=fake_val_fn,
    )

    assert seen["device"] == "cpu"
    assert seen["output_dir"] == tmp_path / "eval" / "exp-005"
    assert seen["output_dir"].is_relative_to(tmp_path)
    assert result["device"] == "cpu"
    assert result["output_dir"] == str(tmp_path / "eval" / "exp-005")


def test_run_evaluation_defaults_device_to_mps(tmp_path):
    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    seen_devices = []

    def fake_val_fn(*, model_path, data_yaml_path, split, device, output_dir):
        seen_devices.append(device)
        return {"overall": {}, "per_class": {}}

    run_evaluation(
        model_path=model_path,
        data_yaml_path=data_yaml_path,
        work_dir=tmp_path,
        run_id="exp-006",
        allowed_roots=[tmp_path],
        val_fn=fake_val_fn,
    )
    assert seen_devices == ["mps"]


def test_run_evaluation_uses_the_test_split_only_when_explicitly_asked(tmp_path):
    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    seen_splits = []

    def fake_val_fn(*, model_path, data_yaml_path, split, device, output_dir):
        seen_splits.append(split)
        return {"overall": {}, "per_class": {}}

    run_evaluation(
        model_path=model_path,
        data_yaml_path=data_yaml_path,
        work_dir=tmp_path,
        run_id="exp-002",
        allowed_roots=[tmp_path],
        split="test",
        val_fn=fake_val_fn,
    )
    assert seen_splits == ["test"]


def test_run_evaluation_rejects_an_invalid_split(tmp_path):
    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    with pytest.raises(ValueError, match="split"):
        run_evaluation(
            model_path=model_path,
            data_yaml_path=data_yaml_path,
            work_dir=tmp_path,
            run_id="exp-003",
            allowed_roots=[tmp_path],
            split="bogus",
            val_fn=lambda **_kwargs: {},
        )


def test_run_evaluation_rejects_a_model_path_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    data_yaml_path = trusted / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    untrusted_model = tmp_path / "best.pt"
    untrusted_model.write_bytes(b"fake")

    with pytest.raises(PathEscapesAllowedRootsError):
        run_evaluation(
            model_path=untrusted_model,
            data_yaml_path=data_yaml_path,
            work_dir=trusted,
            run_id="exp-004",
            allowed_roots=[trusted],
            val_fn=lambda **_kwargs: {},
        )


def test_run_evaluation_rejects_a_work_dir_outside_the_allowed_roots(tmp_path):
    trusted = tmp_path / "trusted"
    trusted.mkdir()
    model_path = trusted / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = trusted / "data.yaml"
    data_yaml_path.write_text("path: x\n")
    untrusted_work_dir = tmp_path / "untrusted"

    with pytest.raises(PathEscapesAllowedRootsError):
        run_evaluation(
            model_path=model_path,
            data_yaml_path=data_yaml_path,
            work_dir=untrusted_work_dir,
            run_id="exp-007",
            allowed_roots=[trusted],
            val_fn=lambda **_kwargs: {},
        )
    assert not untrusted_work_dir.exists()


def test_main_wires_arguments_and_prints_json(tmp_path, capsys, monkeypatch):
    import eval.evaluate as evaluate_module

    def fake_run_evaluation(**kwargs):
        return {"split": kwargs["split"], "overall": {}, "per_class": {}}

    monkeypatch.setattr(evaluate_module, "run_evaluation", fake_run_evaluation)

    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    exit_code = main(
        [
            "--model-path",
            str(model_path),
            "--data-yaml",
            str(data_yaml_path),
            "--run-id",
            "exp-008",
            "--work-dir",
            str(tmp_path / "work"),
            "--split",
            "test",
        ]
    )
    assert exit_code == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["split"] == "test"


def test_main_errors_without_work_dir(monkeypatch, tmp_path):
    monkeypatch.delenv("VISION_WORK_DIR", raising=False)
    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    with pytest.raises(SystemExit) as excinfo:
        main(
            [
                "--model-path",
                str(model_path),
                "--data-yaml",
                str(data_yaml_path),
                "--run-id",
                "exp-009",
            ]
        )
    assert excinfo.value.code == 2


def test_main_stdout_is_exactly_one_json_object_even_when_run_evaluation_prints_noise(
    tmp_path, monkeypatch, capsys
):
    # Regression: Ultralytics prints its own validation logs straight to
    # stdout. Simulate that via the substituted run_evaluation and assert
    # main()'s own stdout still parses as exactly one JSON object.
    import eval.evaluate as evaluate_module

    def noisy_run_evaluation(**kwargs):
        print("val: Scanning labels... 129 images")
        print("Class Images Instances Box(P R mAP50 mAP50-95)")
        return {"split": kwargs["split"], "overall": {}, "per_class": {}}

    monkeypatch.setattr(evaluate_module, "run_evaluation", noisy_run_evaluation)

    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    exit_code = main(
        [
            "--model-path",
            str(model_path),
            "--data-yaml",
            str(data_yaml_path),
            "--run-id",
            "exp-noisy",
            "--work-dir",
            str(tmp_path / "work"),
        ]
    )

    assert exit_code == 0
    captured = capsys.readouterr()
    printed = json.loads(captured.out)
    assert printed["split"] == "val"
    assert "Scanning" not in captured.out
    assert "Scanning" in captured.err
