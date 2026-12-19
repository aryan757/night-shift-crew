"""Runs validation (or, explicitly, the test split) and reports overall
and genuine per-class metrics.

The trial run's RESULT line reported the same mAP50-95 for both classes
(0.497 for both benign and malignant) despite its own README reporting
different per-class mAP50 values (0.752 benign, 0.689 malignant) --
Ultralytics' own `Metric.maps` property fills a class's per-class
mAP50-95 with the *overall* mean mAP when building a quick summary,
which is exactly that bug. This module never uses `.maps`: it reads
`class_result(i)` for each class actually present in the split (via
`ap_class_index`), and reports `None` -- not the overall value -- for a
class with no ground-truth instances in this split, so two different
classes' numbers are never silently equal.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path
from typing import Callable

from common import safe_paths
from common.classes import CLASS_NAMES

ValFn = Callable[..., dict]

# The canonical order Ultralytics' own mean_results()/class_result() use:
# precision, recall, mAP50, mAP50-95.
_METRIC_KEYS = ("precision", "recall", "map50", "map50_95")


def adapt_metrics(
    mean_results,
    class_result_fn: Callable[[int], tuple],
    ap_class_index,
    class_names: dict = CLASS_NAMES,
) -> dict:
    """Builds this project's canonical metrics dict from a metrics-like
    object's own three accessors, without ever substituting one class's
    missing value with the overall mean.

    `mean_results` is a 4-tuple (precision, recall, mAP50, mAP50-95) for
    all classes combined. `class_result_fn(i)` returns that same 4-tuple
    for class id `i`; it is called only for ids in `ap_class_index` (the
    classes that actually had ground-truth instances in this split).
    Every class in `class_names` not in `ap_class_index` gets `None` for
    every metric, explicitly marking it as having no instances here,
    never the overall mean.
    """
    overall = dict(zip(_METRIC_KEYS, (float(v) for v in mean_results)))

    present = {int(class_id) for class_id in ap_class_index}
    per_class: dict[str, dict] = {}
    for class_id in sorted(class_names):
        if class_id in present:
            values = class_result_fn(class_id)
            per_class[str(class_id)] = dict(
                zip(_METRIC_KEYS, (float(v) for v in values))
            )
        else:
            per_class[str(class_id)] = dict.fromkeys(_METRIC_KEYS, None)

    return {"overall": overall, "per_class": per_class}


def _real_val_fn(*, model_path: Path, data_yaml_path: Path, split: str) -> dict:
    """Runs one real Ultralytics validation call. Not exercised by any
    automated test in this milestone (see the manual smoke test,
    Milestone 7, for the one place this runs for real).
    """
    from ultralytics import YOLO  # local import: keeps this module torch-free

    model = YOLO(str(model_path))
    metrics = model.val(data=str(data_yaml_path), split=split)
    return adapt_metrics(
        metrics.mean_results(), metrics.class_result, metrics.ap_class_index
    )


def run_evaluation(
    model_path: Path,
    data_yaml_path: Path,
    allowed_roots,
    split: str = "val",
    val_fn: ValFn | None = None,
) -> dict:
    """Evaluates `model_path` on `split` (default "val"; pass "test" only
    when explicitly asked -- the test split runs once per night, by the
    reporter, for the champion only, per the plan's fairness rules; this
    function itself does not enforce that count, since it has no memory
    of past calls).

    `model_path` and `data_yaml_path` are validated against
    `allowed_roots` before anything is read; see
    common.safe_paths.require_within_allowed_roots. `val_fn` defaults to
    the real Ultralytics call; tests always pass a fake returning this
    module's own canonical dict shape, so no test here needs
    torch/ultralytics or a GPU.
    """
    if split not in ("train", "val", "test"):
        raise ValueError(f"split must be train, val or test, got {split!r}")

    resolved_model_path = safe_paths.require_within_allowed_roots(
        model_path, allowed_roots
    )
    resolved_data_yaml = safe_paths.require_within_allowed_roots(
        data_yaml_path, allowed_roots
    )

    run = val_fn or _real_val_fn
    metrics = run(
        model_path=resolved_model_path, data_yaml_path=resolved_data_yaml, split=split
    )
    return {"split": split, **metrics}


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: `python -m eval.evaluate`, invoked by the
    TypeScript Evaluator tool step as a subprocess. Prints one JSON
    object to stdout.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-path", type=Path, required=True)
    parser.add_argument("--data-yaml", type=Path, required=True)
    parser.add_argument(
        "--split",
        choices=("train", "val", "test"),
        default="val",
        help="Defaults to val; pass --split test only when explicitly asked",
    )
    args = parser.parse_args(argv)

    from common.safe_paths import default_allowed_roots

    summary = run_evaluation(
        model_path=args.model_path,
        data_yaml_path=args.data_yaml,
        allowed_roots=default_allowed_roots(),
        split=args.split,
    )
    print(json.dumps(summary, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
