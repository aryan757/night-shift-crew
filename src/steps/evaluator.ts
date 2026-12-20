/**
 * The Evaluator tool step: runs `$VISION_PYTHON -m eval.evaluate` with its working directory set
 * to one experiment's own worktree's `vision/` folder, never the main checkout's. See
 * `python-runner.ts`'s docstring for why.
 */

import { experimentVisionDir, runPythonModule, type PythonToolStepResult } from "./python-runner.js";

export { experimentVisionDir, type PythonToolStepResult };
export { PythonToolOutputError } from "./python-runner.js";

export interface RunEvaluatorOptions {
  readonly pythonBin: string;
  readonly worktreeDir: string;
  readonly args: readonly string[];
}

/** Runs `pythonBin -m eval.evaluate <args>` with `cwd` set to `experimentVisionDir(worktreeDir)`. */
export function runEvaluator(options: RunEvaluatorOptions): PythonToolStepResult {
  return runPythonModule(options.pythonBin, options.worktreeDir, "eval.evaluate", options.args);
}
