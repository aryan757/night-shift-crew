/**
 * The one-time, by-hand baseline setup (docs/PLAN.md Milestone 9, FIX 5): generates data.yaml,
 * trains the baseline config, evaluates it on val and ONCE on test, measures the train-to-train
 * noise floor (seeds 42 and 43), and writes `champion.json` with the baseline's val/test scores,
 * the measured noise, and the baseline model's path -- failing loudly when
 * `CHAMPION_MARGIN_MAP50_95` does not exceed the measured noise.
 *
 * Every step is idempotent, keyed by (a fixed step-store path, `SETUP_BASELINE_ID`, step name) via
 * `checkpoint/experiment-store.ts`'s `isStepDone`/`markStepDone`: a kill-and-restart re-reads a
 * finished step's own result from `champion.json` instead of redoing it, so the whole setup is
 * safe to resume. `runPythonModuleFn` defaults to the real `steps/python-runner.ts`'s
 * `runPythonModule` (run from `options.repoDir`, i.e. the main checkout's own `vision/`, never a
 * worktree -- there is no experiment yet at setup time); every test injects a fake instead, so no
 * test here runs real training.
 */

import {
  getAttempts,
  isStepDone,
  markStepDone,
  recordAttempt
} from "../checkpoint/experiment-store.js";
import { mergeChampionJson, readChampionJson } from "../checkpoint/champion-json.js";
import { runPythonModule, type PythonToolStepResult } from "../steps/python-runner.js";

export const SETUP_BASELINE_ID = "setup-baseline";

export class SetupBaselineError extends Error {}

export type RunPythonModuleFn = (moduleName: string, args: readonly string[]) => PythonToolStepResult;

export interface SetupBaselineOptions {
  readonly pythonBin: string;
  /** The main checkout's own root; its `vision/` subfolder is run from directly (see
   * `steps/python-runner.ts`'s `experimentVisionDir`, reused here with the repo root standing in
   * for a worktree root). */
  readonly repoDir: string;
  readonly dataDir: string;
  readonly workDir: string;
  readonly championJsonPath: string;
  readonly stepStorePath: string;
  readonly marginMap5095: number;
  readonly runPythonModuleFn?: RunPythonModuleFn;
}

export interface SetupBaselineResult {
  readonly dataYamlPath: string;
  readonly bestPt: string;
  readonly baselineValMap5095: number;
  readonly baselineTestMap5095: number;
  readonly noiseFloorMap5095: number;
  readonly championJson: Record<string, unknown>;
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== "object" || value === null) {
    throw new SetupBaselineError("Expected a Python tool step to print a JSON object");
  }
  return value as Record<string, unknown>;
}

function requireString(record: Record<string, unknown>, key: string, context: string): string {
  const value = record[key];
  if (typeof value !== "string") {
    throw new SetupBaselineError(`${context}: expected string field "${key}", got ${JSON.stringify(value)}`);
  }
  return value;
}

function requireNumber(record: Record<string, unknown>, key: string, context: string): number {
  const value = record[key];
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new SetupBaselineError(`${context}: expected numeric field "${key}", got ${JSON.stringify(value)}`);
  }
  return value;
}

/** Runs the full setup, step by step, idempotently. Steps, in order: `data_yaml`, `train`,
 * `eval_val`, `eval_test`, `measure_noise`, `finalize`. Each already-done step is skipped and its
 * prior result re-read from `champion.json` instead of recomputed. */
export function runSetupBaseline(options: SetupBaselineOptions): SetupBaselineResult {
  const runPythonModuleFn: RunPythonModuleFn =
    options.runPythonModuleFn ??
    ((moduleName, args) => runPythonModule(options.pythonBin, options.repoDir, moduleName, args));

  const dataYamlPath = ensureDataYaml(options, runPythonModuleFn);
  const bestPt = ensureTrained(options, runPythonModuleFn, dataYamlPath);
  const baselineValMap5095 = ensureEvaluated(options, runPythonModuleFn, dataYamlPath, bestPt, "val");
  const baselineTestMap5095 = ensureEvaluated(options, runPythonModuleFn, dataYamlPath, bestPt, "test");
  const noiseFloorMap5095 = ensureNoiseMeasured(options, runPythonModuleFn, dataYamlPath);
  const championJson = finalize(options, bestPt, baselineValMap5095, baselineTestMap5095, noiseFloorMap5095);

  return { dataYamlPath, bestPt, baselineValMap5095, baselineTestMap5095, noiseFloorMap5095, championJson };
}

function ensureDataYaml(options: SetupBaselineOptions, run: RunPythonModuleFn): string {
  const step = "data_yaml";
  if (isStepDone(options.stepStorePath, SETUP_BASELINE_ID, step)) {
    const champion = readChampionJson(options.championJsonPath);
    return requireString(champion, "dataYamlPath", "resuming data_yaml");
  }
  recordAttempt(options.stepStorePath, SETUP_BASELINE_ID, step);
  const result = asRecord(run("train.data_yaml", ["--work-dir", options.workDir, "--data-dir", options.dataDir]).parsed);
  const dataYamlPath = requireString(result, "data_yaml_path", "train.data_yaml");
  mergeChampionJson(options.championJsonPath, { dataYamlPath });
  markStepDone(options.stepStorePath, SETUP_BASELINE_ID, step);
  return dataYamlPath;
}

function ensureTrained(options: SetupBaselineOptions, run: RunPythonModuleFn, dataYamlPath: string): string {
  const step = "train";
  if (isStepDone(options.stepStorePath, SETUP_BASELINE_ID, step)) {
    const champion = readChampionJson(options.championJsonPath);
    return requireString(champion, "baselineModelPath", "resuming train");
  }
  recordAttempt(options.stepStorePath, SETUP_BASELINE_ID, step);
  const result = asRecord(
    run("train.trainer", [
      "--experiment-id",
      "baseline",
      "--data-yaml",
      dataYamlPath,
      "--work-dir",
      options.workDir
    ]).parsed
  );
  const bestPt = requireString(result, "best_pt", "train.trainer");
  mergeChampionJson(options.championJsonPath, { baselineModelPath: bestPt });
  markStepDone(options.stepStorePath, SETUP_BASELINE_ID, step);
  return bestPt;
}

function ensureEvaluated(
  options: SetupBaselineOptions,
  run: RunPythonModuleFn,
  dataYamlPath: string,
  bestPt: string,
  split: "val" | "test"
): number {
  const step = `eval_${split}`;
  const scoreKey = split === "val" ? "baselineValMap5095" : "baselineTestMap5095";
  const overallKey = split === "val" ? "baselineValOverall" : "baselineTestOverall";
  const perClassKey = split === "val" ? "baselineValPerClass" : "baselineTestPerClass";

  if (isStepDone(options.stepStorePath, SETUP_BASELINE_ID, step)) {
    const champion = readChampionJson(options.championJsonPath);
    return requireNumber(champion, scoreKey, `resuming ${step}`);
  }
  recordAttempt(options.stepStorePath, SETUP_BASELINE_ID, step);
  const result = asRecord(
    run("eval.evaluate", [
      "--model-path",
      bestPt,
      "--data-yaml",
      dataYamlPath,
      "--run-id",
      `baseline-${split}`,
      "--work-dir",
      options.workDir,
      "--split",
      split
    ]).parsed
  );
  const overall = asRecord(result.overall);
  const map5095 = requireNumber(overall, "map50_95", `eval.evaluate (${split})`);
  mergeChampionJson(options.championJsonPath, {
    [scoreKey]: map5095,
    [overallKey]: overall,
    [perClassKey]: result.per_class ?? {}
  });
  markStepDone(options.stepStorePath, SETUP_BASELINE_ID, step);
  return map5095;
}

function ensureNoiseMeasured(options: SetupBaselineOptions, run: RunPythonModuleFn, dataYamlPath: string): number {
  const step = "measure_noise";
  if (isStepDone(options.stepStorePath, SETUP_BASELINE_ID, step)) {
    const champion = readChampionJson(options.championJsonPath);
    return requireNumber(champion, "noise_floor_map50_95", "resuming measure_noise");
  }
  recordAttempt(options.stepStorePath, SETUP_BASELINE_ID, step);
  // scripts/measure_noise.py writes noise_floor_map50_95/noise_measurement into champion.json
  // itself (see write_noise_to_champion_json) and, given --margin, asserts the margin exceeds the
  // measured noise before it ever prints its JSON summary -- an uncaught Python exception there
  // means no JSON reaches stdout, which the shared runPythonModule already turns into a thrown
  // PythonToolOutputError. The explicit check below is a TS-side backstop with the same strict-
  // inequality rule, so this behavior is exercised even against a fake runPythonModuleFn that does
  // not replicate measure_noise.py's own Python-side assertion.
  const result = asRecord(
    run("scripts.measure_noise", [
      "--data-yaml",
      dataYamlPath,
      "--work-dir",
      options.workDir,
      "--champion-json",
      options.championJsonPath,
      "--margin",
      String(options.marginMap5095)
    ]).parsed
  );
  const noiseFloor = requireNumber(result, "noise_floor_map50_95", "scripts.measure_noise");
  // The real scripts/measure_noise.py already writes noise_floor_map50_95/noise_measurement into
  // champion.json itself (write_noise_to_champion_json); this merge makes that durable from the
  // orchestrator's own side too, so a resume reads the same value back whether the step ran as a
  // real subprocess or (in a test) a fake runPythonModuleFn that never touches champion.json.
  mergeChampionJson(options.championJsonPath, { noise_floor_map50_95: noiseFloor, noise_measurement: result });
  if (!(options.marginMap5095 > noiseFloor)) {
    throw new SetupBaselineError(
      `CHAMPION_MARGIN_MAP50_95 (${options.marginMap5095}) must be greater than the measured ` +
        `noise floor (${noiseFloor}); a smaller or equal margin could let pure train-to-train ` +
        "noise look like a genuine improvement."
    );
  }
  markStepDone(options.stepStorePath, SETUP_BASELINE_ID, step);
  return noiseFloor;
}

function finalize(
  options: SetupBaselineOptions,
  bestPt: string,
  baselineValMap5095: number,
  baselineTestMap5095: number,
  noiseFloorMap5095: number
): Record<string, unknown> {
  const step = "finalize";
  if (!isStepDone(options.stepStorePath, SETUP_BASELINE_ID, step)) {
    recordAttempt(options.stepStorePath, SETUP_BASELINE_ID, step);
    mergeChampionJson(options.championJsonPath, {
      baselineModelPath: bestPt,
      baselineValMap5095,
      baselineTestMap5095,
      championMarginMap5095: options.marginMap5095,
      baselineSetupCompletedAt: new Date().toISOString()
    });
    markStepDone(options.stepStorePath, SETUP_BASELINE_ID, step);
  }
  return readChampionJson(options.championJsonPath);
}

/** How many times `step` was actually attempted; exposed for tests, mirroring
 * `workflow.ts`'s `attemptsFor`. */
export function setupBaselineAttemptsFor(stepStorePath: string, step: string): number {
  return getAttempts(stepStorePath, SETUP_BASELINE_ID, step);
}
