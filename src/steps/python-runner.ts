/**
 * Shared machinery for every vision/ Python tool-step invocation: runs `pythonBin -m <moduleName>
 * <args>` with `cwd` set to one experiment's own worktree's `vision/` folder -- never the main
 * checkout's -- so training/evaluation always runs the code Tirion actually wrote for that
 * experiment (docs/PLAN.md Milestone 8's worktree-sourced-execution rule). Used by
 * `steps/trainer.ts` and `steps/evaluator.ts`.
 */

import { spawnSync } from "node:child_process";
import { join } from "node:path";

export function experimentVisionDir(worktreeDir: string): string {
  return join(worktreeDir, "vision");
}

export interface PythonToolStepResult {
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly parsed: unknown;
}

export class PythonToolOutputError extends Error {
  constructor(message: string, public readonly stdout: string, public readonly stderr: string) {
    super(message);
    this.name = "PythonToolOutputError";
  }
}

/** Runs `pythonBin -m moduleName <args>` with `cwd` set to `experimentVisionDir(worktreeDir)`, and
 * parses its stdout as the one JSON object every vision/ tool script prints (see
 * `vision/common/stdout_guard.py`). Throws `PythonToolOutputError` if stdout is not valid JSON;
 * does not itself check the process's own exit code against anything -- the caller decides what a
 * non-zero exit means for its own purposes. `spawnSync` is used directly (never mocked); a test
 * spawns the real Python interpreter against a tiny worktree-shaped fixture tree, proving the
 * actual `cwd` the subprocess saw, not merely that the right string was built. */
export function runPythonModule(
  pythonBin: string,
  worktreeDir: string,
  moduleName: string,
  args: readonly string[]
): PythonToolStepResult {
  const cwd = experimentVisionDir(worktreeDir);
  const result = spawnSync(pythonBin, ["-m", moduleName, ...args], { cwd, encoding: "utf8" });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";

  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new PythonToolOutputError(
      `${moduleName} did not print one parseable JSON object to stdout: ${String(error)}`,
      stdout,
      stderr
    );
  }

  return { exitCode: result.status, stdout, stderr, parsed };
}
