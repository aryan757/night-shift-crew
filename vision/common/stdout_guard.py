"""Redirects noisy library stdout to stderr for the duration of a block.

Every vision/ tool script's `main()` prints exactly one JSON object to
stdout (the TypeScript tool steps parse it with `JSON.parse`). A real
smoke run found that Ultralytics prints its own download, progress,
training and validation logs directly to stdout, which would corrupt
that contract. Any call that might trigger that noise -- training,
validation, or a pretrained-weight download -- runs inside
`quiet_stdout()`, which redirects stdout to stderr until it exits.
"""

from __future__ import annotations

import contextlib
import sys
from collections.abc import Iterator


@contextlib.contextmanager
def quiet_stdout() -> Iterator[None]:
    """Redirects stdout to stderr for the duration of the `with` block.

    Restores the original stdout on exit, including when the block
    raises. Nested use is safe: an inner `quiet_stdout()` simply
    redirects to the (already redirected) current stdout.
    """
    with contextlib.redirect_stdout(sys.stderr):
        yield
