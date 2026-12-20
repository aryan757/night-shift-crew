/**
 * The Trainer tool step: runs `$VISION_PYTHON -m train.trainer` with its working directory set to
 * one experiment's own worktree's `vision/` folder, never the main checkout's. See
 * `python-runner.ts`'s docstring for why.
 */

import { experimentVisionDir, runPythonModule, type PythonToolStepResult } from "./python-runner.js";

export { experimentVisionDir, type PythonToolStepResult };
export { PythonToolOutputError } from "./python-runner.js";

export interface RunTrainerOptions {
  readonly pythonBin: string;
  readonly worktreeDir: string;
  readonly args: readonly string[];
}

/** Runs `pythonBin -m train.trainer <args>` with `cwd` set to `experimentVisionDir(worktreeDir)`. */
export function runTrainer(options: RunTrainerOptions): PythonToolStepResult {
  return runPythonModule(options.pythonBin, options.worktreeDir, "train.trainer", options.args);
}
