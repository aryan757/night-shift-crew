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

    def fake_val_fn(*, model_path, data_yaml_path, split):
        seen_splits.append(split)
        return {"overall": {"precision": 1, "recall": 1, "map50": 1, "map50_95": 1}, "per_class": {}}

    result = run_evaluation(
        model_path=model_path,
        data_yaml_path=data_yaml_path,
        allowed_roots=[tmp_path],
        val_fn=fake_val_fn,
    )
    assert seen_splits == ["val"]
    assert result["split"] == "val"


def test_run_evaluation_uses_the_test_split_only_when_explicitly_asked(tmp_path):
    model_path = tmp_path / "best.pt"
    model_path.write_bytes(b"fake")
    data_yaml_path = tmp_path / "data.yaml"
    data_yaml_path.write_text("path: x\n")

    seen_splits = []

    def fake_val_fn(*, model_path, data_yaml_path, split):
        seen_splits.append(split)
        return {"overall": {}, "per_class": {}}

    run_evaluation(
        model_path=model_path,
        data_yaml_path=data_yaml_path,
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
            allowed_roots=[trusted],
            val_fn=lambda **_kwargs: {},
        )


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
        ["--model-path", str(model_path), "--data-yaml", str(data_yaml_path), "--split", "test"]
    )
    assert exit_code == 0
    printed = json.loads(capsys.readouterr().out)
    assert printed["split"] == "test"
