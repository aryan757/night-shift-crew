/**
 * `npm run shift`: the real-world entry point for Milestone 10's full-night orchestration. Runs
 * every startup check (failing loudly before anything else happens, per docs/PLAN.md item 1),
 * resolves every real dependency from the environment (`config/env.ts`/`config/bins.ts`, Omega's
 * own `createProviderFromModel` for `OMEGA_MODEL`), prints the caffeinate reminder, then calls
 * `runShift` with no fakes anywhere -- the one place in this project a real Tirion run, a real git
 * push, a real SonarQube poll, and real training can all actually happen.
 *
 * Every path under `paths.runStorePath`'s per-night subfolder (`shift.log`, the report files) is
 * written directly to disk and never committed by this process -- the user commits `runs/` by
 * hand each morning (docs/PLAN.md item 2).
 */

import { createProviderFromModel } from "@future-agi/omega-core";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { loadCatalogue } from "../catalogue/experiments.js";
import { getGhBin, getGitBin, getTirionBin, getVisionPythonBin } from "../config/bins.js";
import {
  getAutoMerge,
  getChampionJsonPath,
  getChampionMarginMap5095,
  getEnv,
  getEpochsOverride,
  getExperimentTimeLimitMinutes,
  getMaxExperimentsPerNight,
  getMaxTirionRunsPerNight,
  getOmegaModel,
  getRepoDir,
  getRunStorePath,
  getShiftHours,
  getSonarQubeOrg,
  getSonarQubeProjectKey,
  getSonarQubeUrl,
  getVisionWorkDir
} from "../config/env.js";
import type { ShiftDeps, ShiftLimits, ShiftPaths } from "./orchestrator.js";
import { runShift } from "./orchestrator.js";
import { runStartupChecks, StartupCheckError } from "./startup-checks.js";

/** One night's own subfolder name under `RUN_STORE_PATH`: `NSV_NIGHT_ID` if set (so a restart
 * after a kill reuses the SAME night's folder rather than starting a new one by date alone within
 * the same calendar day across a process restart near midnight), otherwise today's UTC date. */
function nightId(env: NodeJS.ProcessEnv = process.env): string {
  return env.NSV_NIGHT_ID ?? new Date().toISOString().slice(0, 10);
}

function buildPaths(): ShiftPaths {
  const repoDir = getRepoDir();
  const runStorePath = getRunStorePath();
  const night = nightId();
  const nightDir = join(runStorePath, night);
  const workDir = getVisionWorkDir();
  return {
    repoDir,
    shiftStorePath: join(nightDir, "shift-state.json"),
    experimentStorePath: join(nightDir, "experiment-store.json"),
    historyPath: join(nightDir, "experiment-history.json"),
    championJsonPath: getChampionJsonPath(),
    logPath: join(nightDir, "shift.log"),
    reportDir: nightDir,
    workDir,
    worktreesDir: join(workDir, "worktrees")
  };
}

function buildLimits(): ShiftLimits {
  return {
    shiftHours: getShiftHours(),
    maxExperimentsPerNight: getMaxExperimentsPerNight() ?? 20,
    maxTirionRunsPerNight: getMaxTirionRunsPerNight() ?? 12
  };
}

export async function main(): Promise<number> {
  const repoDir = getRepoDir();
  const check = runStartupChecks({
    repoDir,
    championJsonPath: getChampionJsonPath(),
    visionWorkDir: getEnv("VISION_WORK_DIR"),
    visionDataDir: getEnv("VISION_DATA_DIR")
  });
  console.log(check.caffeinateReminder);

  const paths = buildPaths();
  mkdirSync(paths.reportDir, { recursive: true });

  const omegaModel = getOmegaModel();
  const model = createProviderFromModel(omegaModel);

  const deps: ShiftDeps = {
    model,
    catalogue: loadCatalogue(),
    gitBin: getGitBin(),
    ghBin: getGhBin(),
    tirionBin: getTirionBin(),
    pythonBin: getVisionPythonBin(),
    autoMerge: getAutoMerge(),
    championMarginMap5095: getChampionMarginMap5095(),
    sonarQubeUrl: getSonarQubeUrl(),
    sonarQubeProjectKey: getSonarQubeProjectKey(),
    epochsOverride: getEpochsOverride(),
    experimentTimeLimitMinutes: getExperimentTimeLimitMinutes()
  };
  void getSonarQubeOrg(); // read (and thus validated, if invalid) even though the client itself does not need it

  const summary = await runShift(paths, buildLimits(), deps);
  console.log(
    JSON.stringify(
      {
        shiftStartedAt: summary.shiftStartedAt,
        shiftEndedAt: summary.shiftEndedAt,
        experimentCount: summary.experimentResults.length
      },
      null,
      2
    )
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error: unknown) => {
      if (error instanceof StartupCheckError) {
        console.error(error.message);
      } else {
        console.error(error);
      }
      process.exitCode = 1;
    });
}
