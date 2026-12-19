"""The two detection classes every part of this project agrees on.

Kept in one place so data.yaml generation, training, evaluation and the
error report all name the same two classes the same way.
"""

from __future__ import annotations

CLASS_NAMES: dict[int, str] = {0: "benign", 1: "malignant"}
