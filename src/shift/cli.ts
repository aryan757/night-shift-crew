/**
 * Runs one shift round as a standalone process: `node --import tsx src/shift/cli.ts`, reading every
 * path and the experiment list from `NSV_*` environment variables, and writing the round's result
 * as JSON to `NSV_RESULT_PATH`. Exists so a test can send a real SIGKILL to a real OS process mid-
 * round and prove the next invocation resumes correctly; see `test/shift/kill.test.ts`.
 */

import { writeFileSync } from "node:fs";
import { runShiftRound, type ShiftRunnerPaths } from "./runner.js";
import type { StubExperimentItem } from "../workflow.js";

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (value === undefined || value === "") {
    throw new MissingCliEnvError(name);
  }
  return value;
}

export class MissingCliEnvError extends Error {
  constructor(public readonly name: string) {
    super(`Missing required environment variable: ${name}`);
    this.name = "MissingCliEnvError";
  }
}

export async function main(): Promise<number> {
  const paths: ShiftRunnerPaths = {
    shiftStorePath: requiredEnv("NSV_SHIFT_STORE_PATH"),
    experimentStorePath: requiredEnv("NSV_EXPERIMENT_STORE_PATH"),
    workflowCheckpointPath: requiredEnv("NSV_WORKFLOW_CHECKPOINT_PATH"),
    childCheckpointsPath: requiredEnv("NSV_CHILD_CHECKPOINTS_PATH")
  };
  const resultPath = requiredEnv("NSV_RESULT_PATH");
  const items = JSON.parse(requiredEnv("NSV_ITEMS_JSON")) as StubExperimentItem[];

  const result = await runShiftRound(paths, items);
  writeFileSync(resultPath, JSON.stringify(result, null, 2));
  return 0;
}

// Only run when this file is the process entry point, not when a test imports `main` directly.
if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      console.error(error);
      process.exitCode = 1;
    });
}
