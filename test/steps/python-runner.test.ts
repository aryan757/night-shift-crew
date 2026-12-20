import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { runEvaluator } from "../../src/steps/evaluator.js";
import { runTrainer } from "../../src/steps/trainer.js";
import { PythonToolOutputError, experimentVisionDir } from "../../src/steps/python-runner.js";

const PYTHON_BIN = "python3";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-python-runner-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** Writes a tiny runnable `train` (or `eval`) package under `visionDir` whose `trainer.py`
 * (or `evaluate.py`) prints `{"marker": "<marker>"}` -- nothing else -- when run as
 * `python3 -m train.trainer` (or `-m eval.evaluate`) from inside `visionDir`. */
function writeMarkerModule(visionDir: string, packageName: string, moduleFile: string, marker: string): void {
  const packageDir = join(visionDir, packageName);
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "__init__.py"), "");
  writeFileSync(
    join(packageDir, moduleFile),
    `import json\nprint(json.dumps({"marker": "${marker}"}))\n`
  );
}

test("experimentVisionDir points at <worktreeDir>/vision", () => {
  assert.equal(experimentVisionDir("/some/worktree"), join("/some/worktree", "vision"));
});

test("runTrainer runs the experiment WORKTREE's own train.trainer, not a main-checkout copy with the same module path", () => {
  const mainCheckoutVision = join(dir, "main-checkout", "vision");
  writeMarkerModule(mainCheckoutVision, "train", "trainer.py", "main-checkout-trainer");

  const worktreeDir = join(dir, "experiments", "exp-1");
  const worktreeVision = experimentVisionDir(worktreeDir);
  writeMarkerModule(worktreeVision, "train", "trainer.py", "worktree-trainer");

  const result = runTrainer({ pythonBin: PYTHON_BIN, worktreeDir, args: [] });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.parsed, { marker: "worktree-trainer" });
  // A regression where the tool step accidentally shelled out against the main checkout would
  // have printed "main-checkout-trainer" instead.
  assert.notDeepEqual(result.parsed, { marker: "main-checkout-trainer" });
});

test("runEvaluator runs the experiment worktree's own eval.evaluate, not the main checkout's", () => {
  const mainCheckoutVision = join(dir, "main-checkout", "vision");
  writeMarkerModule(mainCheckoutVision, "eval", "evaluate.py", "main-checkout-evaluate");

  const worktreeDir = join(dir, "experiments", "exp-2");
  const worktreeVision = experimentVisionDir(worktreeDir);
  writeMarkerModule(worktreeVision, "eval", "evaluate.py", "worktree-evaluate");

  const result = runEvaluator({ pythonBin: PYTHON_BIN, worktreeDir, args: [] });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.parsed, { marker: "worktree-evaluate" });
});

test("runTrainer throws PythonToolOutputError when stdout is not parseable JSON", () => {
  const worktreeDir = join(dir, "experiments", "exp-3");
  const visionDir = experimentVisionDir(worktreeDir);
  const packageDir = join(visionDir, "train");
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "__init__.py"), "");
  writeFileSync(join(packageDir, "trainer.py"), "print('not json at all')\n");

  assert.throws(
    () => runTrainer({ pythonBin: PYTHON_BIN, worktreeDir, args: [] }),
    PythonToolOutputError
  );
});

test("runTrainer passes extra args through to the Python module", () => {
  const worktreeDir = join(dir, "experiments", "exp-4");
  const visionDir = experimentVisionDir(worktreeDir);
  const packageDir = join(visionDir, "train");
  mkdirSync(packageDir, { recursive: true });
  writeFileSync(join(packageDir, "__init__.py"), "");
  writeFileSync(
    join(packageDir, "trainer.py"),
    "import json, sys\nprint(json.dumps({\"argv\": sys.argv[1:]}))\n"
  );

  const result = runTrainer({ pythonBin: PYTHON_BIN, worktreeDir, args: ["--experiment-id", "exp-4"] });
  assert.deepEqual(result.parsed, { argv: ["--experiment-id", "exp-4"] });
});
