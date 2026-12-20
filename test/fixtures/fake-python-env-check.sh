#!/bin/bash
# A fake `python` executable for the local-tests-env regression test: never real Python, never
# real pytest. Stands in for `python -m pytest -q`, checking only that the calling process's
# environment does NOT carry the secret-shaped variables this test cares about -- exits 0 (as
# pytest would for an all-green run) when clean, exits 1 (as pytest would for a failure) otherwise.
set -euo pipefail

if [ -n "${CHAMPION_MARGIN_MAP50_95:-}" ] || [ -n "${SUPER_SECRET_API_KEY:-}" ]; then
  echo "fake-python: a secret-shaped environment variable leaked into local tests" >&2
  exit 1
fi

echo "1 passed in 0.01s"
exit 0
