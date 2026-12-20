/**
 * `npm run setup-baseline`: runs the one-time baseline setup (see `setup-baseline.ts`) by hand,
 * before the first night. Reads every path and the margin from environment variables, exactly
 * like every other CLI entry point in this project.
 */

import { getEnv, requireEnv } from "../config/env.js";
import { getVisionPythonBin } from "../config/bins.js";
import { runSetupBaseline } from "./setup-baseline.js";

export class MissingCliEnvError extends Error {
  constructor(public readonly name: string) {
    super(`Missing required environment variable: ${name}`);
    this.name = "MissingCliEnvError";
  }
}

function requiredEnv(name: string): string {
  try {
    return requireEnv(name);
  } catch {
    throw new MissingCliEnvError(name);
  }
}

export function main(): number {
  // getVisionPythonBin() validates VISION_PYTHON is set to an absolute, existing, executable
  // path, instead of a bare interpreter name the OS's PATH could resolve to anything
  // (SonarQube typescript:S4036).
  const pythonBin = getVisionPythonBin();
  const dataDir = requiredEnv("VISION_DATA_DIR");
  const workDir = requiredEnv("VISION_WORK_DIR");
  const marginRaw = requiredEnv("CHAMPION_MARGIN_MAP50_95");
  const margin = Number(marginRaw);
  if (!Number.isFinite(margin)) {
    throw new Error(`CHAMPION_MARGIN_MAP50_95 must be a number, got: ${marginRaw}`);
  }
  const repoDir = getEnv("NSV_REPO_DIR", process.cwd())!;
  const championJsonPath = getEnv("NSV_CHAMPION_JSON_PATH", `${repoDir}/champion.json`)!;
  const stepStorePath = getEnv("NSV_SETUP_BASELINE_STORE_PATH", `${workDir}/setup-baseline-store.json`)!;

  const result = runSetupBaseline({
    pythonBin,
    repoDir,
    dataDir,
    workDir,
    championJsonPath,
    stepStorePath,
    marginMap5095: margin
  });

  console.log(
    JSON.stringify(
      {
        dataYamlPath: result.dataYamlPath,
        bestPt: result.bestPt,
        baselineValMap5095: result.baselineValMap5095,
        baselineTestMap5095: result.baselineTestMap5095,
        noiseFloorMap5095: result.noiseFloorMap5095
      },
      null,
      2
    )
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    process.exitCode = main();
  } catch (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
