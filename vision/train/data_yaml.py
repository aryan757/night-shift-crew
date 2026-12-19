"""Generates the Ultralytics data.yaml for the converted BUSI-WHU dataset.

VISION_DATA_DIR (images/, labels/, split from data/split.json) has no
data.yaml of its own (Milestone 3 only writes the split file and the
image/label trees). This writes one into VISION_WORK_DIR, outside the
repo, pointing at VISION_DATA_DIR's own image folders.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from common import safe_paths
from common.classes import CLASS_NAMES
from common.stdout_guard import quiet_stdout


def _yaml_scalar(value: str) -> str:
    """A minimally-quoted YAML scalar for a plain path/name string.

    Dependency-free by design: this project's CI test job installs no
    torch/ultralytics, and PyYAML is not among its light dependencies
    either, so data.yaml's handful of flat key-value lines are built as
    plain text instead of pulled in as a new dependency just for this.
    Always double-quoting keeps a path containing a space, colon or
    `#` safe without needing to detect which values require it.
    """
    escaped = str(value).replace("\\", "\\\\").replace('"', '\\"')
    return f'"{escaped}"'


def data_yaml_text(data_dir: Path) -> str:
    """The data.yaml content as text, in the form Ultralytics expects."""
    lines = [
        f"path: {_yaml_scalar(str(data_dir))}",
        "train: images/train",
        "val: images/val",
        "test: images/test",
        "names:",
    ]
    for class_id in sorted(CLASS_NAMES):
        lines.append(f"  {class_id}: {_yaml_scalar(CLASS_NAMES[class_id])}")
    return "\n".join(lines) + "\n"


def generate_data_yaml(
    work_dir: Path, data_dir: Path, allowed_roots, filename: str = "data.yaml"
) -> Path:
    """Writes data.yaml into `work_dir` and returns its resolved path.

    Both `work_dir` and `data_dir` are validated against `allowed_roots`
    before anything is written; see
    common.safe_paths.require_within_allowed_roots.
    """
    resolved_work_dir = safe_paths.require_within_allowed_roots(work_dir, allowed_roots)
    resolved_data_dir = safe_paths.require_within_allowed_roots(data_dir, allowed_roots)

    resolved_work_dir.mkdir(parents=True, exist_ok=True)
    target = resolved_work_dir / filename
    target.write_text(data_yaml_text(resolved_data_dir), encoding="utf-8")

    return target


def main(argv: list[str] | None = None) -> int:
    """CLI entry point: `python -m train.data_yaml`. Prints one JSON
    object to stdout, like every other vision/ tool script.
    """
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--work-dir", type=Path, default=os.environ.get("VISION_WORK_DIR")
    )
    parser.add_argument(
        "--data-dir", type=Path, default=os.environ.get("VISION_DATA_DIR")
    )
    args = parser.parse_args(argv)

    if args.work_dir is None:
        parser.error("--work-dir or VISION_WORK_DIR is required")
    if args.data_dir is None:
        parser.error("--data-dir or VISION_DATA_DIR is required")

    with quiet_stdout():  # consistent with every other vision/ tool script
        target = generate_data_yaml(
            work_dir=args.work_dir,
            data_dir=args.data_dir,
            allowed_roots=safe_paths.default_allowed_roots(),
        )
    print(json.dumps({"data_yaml_path": str(target)}, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":  # pragma: no cover
    sys.exit(main())
