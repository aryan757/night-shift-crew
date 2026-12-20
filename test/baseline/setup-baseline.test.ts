import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { readChampionJson } from "../../src/checkpoint/champion-json.js";
import {
  SetupBaselineError,
  runSetupBaseline,
  setupBaselineAttemptsFor,
  type RunPythonModuleFn
} from "../../src/baseline/setup-baseline.js";
import type { PythonToolStepResult } from "../../src/steps/python-runner.js";

let dir: string;
let championJsonPath: string;
let stepStorePath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-setup-baseline-"));
  championJsonPath = join(dir, "champion.json");
  stepStorePath = join(dir, "setup-baseline-store.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function ok(parsed: unknown): PythonToolStepResult {
  return { exitCode: 0, stdout: JSON.stringify(parsed), stderr: "", parsed };
}

/** A fake runPythonModuleFn that never runs real training: every module call is answered from a
 * fixed table of scripted responses, keyed by module name and (for eval.evaluate) --split. */
function makeFakeRunner(overrides: { noiseFloor?: number } = {}): { fn: RunPythonModuleFn; calls: Array<[string, readonly string[]]> } {
  const calls: Array<[string, readonly string[]]> = [];
  const noiseFloor = overrides.noiseFloor ?? 0.01;
  const fn: RunPythonModuleFn = (moduleName, args) => {
    calls.push([moduleName, args]);
    if (moduleName === "train.data_yaml") {
      return ok({ data_yaml_path: join(dir, "data.yaml") });
    }
    if (moduleName === "train.trainer") {
      return ok({
        experiment_id: "baseline",
        resumed: false,
        best_pt: join(dir, "weights", "best.pt"),
        last_pt: join(dir, "weights", "last.pt"),
        results_csv: join(dir, "results.csv")
      });
    }
    if (moduleName === "eval.evaluate") {
      const splitIndex = args.indexOf("--split");
      const split = args[splitIndex + 1];
      const score = split === "val" ? 0.6 : 0.58;
      return ok({
        split,
        overall: { precision: 0.7, recall: 0.65, map50: 0.8, map50_95: score },
        per_class: {
          "0": { precision: 0.7, recall: 0.65, map50: 0.8, map50_95: score },
          "1": { precision: 0.7, recall: 0.65, map50: 0.8, map50_95: score }
        }
      });
    }
    if (moduleName === "scripts.measure_noise") {
      return ok({ seed_a: 42, seed_b: 43, val_map50_95_seed_a: 0.6, val_map50_95_seed_b: 0.6 - noiseFloor, noise_floor_map50_95: noiseFloor });
    }
    throw new Error(`unexpected module: ${moduleName}`);
  };
  return { fn, calls };
}

const BASE_OPTIONS = () => ({
  pythonBin: "python3",
  repoDir: "/repo",
  dataDir: "/data",
  workDir: "/work"
});

test("runs every step once, in order, and writes the baseline fields to champion.json", () => {
  const { fn, calls } = makeFakeRunner();
  const result = runSetupBaseline({
    ...BASE_OPTIONS(),
    championJsonPath,
    stepStorePath,
    marginMap5095: 0.02,
    runPythonModuleFn: fn
  });

  assert.equal(result.baselineValMap5095, 0.6);
  assert.equal(result.baselineTestMap5095, 0.58);
  assert.equal(result.noiseFloorMap5095, 0.01);
  assert.ok(result.bestPt.endsWith("best.pt"));

  const champion = readChampionJson(championJsonPath);
  assert.equal(champion.baselineValMap5095, 0.6);
  assert.equal(champion.baselineTestMap5095, 0.58);
  assert.equal(champion.baselineModelPath, result.bestPt);
  assert.equal(champion.championMarginMap5095, 0.02);
  assert.ok(typeof champion.baselineSetupCompletedAt === "string");

  assert.deepEqual(
    calls.map(([moduleName]) => moduleName),
    ["train.data_yaml", "train.trainer", "eval.evaluate", "eval.evaluate", "scripts.measure_noise"]
  );
  for (const step of ["data_yaml", "train", "eval_val", "eval_test", "measure_noise", "finalize"]) {
    assert.equal(setupBaselineAttemptsFor(stepStorePath, step), 1);
  }
});

test("resuming after a kill skips already-done steps and does not call their Python module again", () => {
  const first = makeFakeRunner();
  runSetupBaseline({
    ...BASE_OPTIONS(),
    championJsonPath,
    stepStorePath,
    marginMap5095: 0.02,
    runPythonModuleFn: first.fn
  });

  // Simulate a second process: a fresh runner function (as a real restart's fresh subprocess call
  // would be), against the same on-disk champion.json and step store.
  const second = makeFakeRunner();
  const result = runSetupBaseline({
    ...BASE_OPTIONS(),
    championJsonPath,
    stepStorePath,
    marginMap5095: 0.02,
    runPythonModuleFn: second.fn
  });

  // None of the already-done steps ran again.
  assert.deepEqual(second.calls, []);
  assert.equal(result.baselineValMap5095, 0.6);
  assert.equal(result.baselineTestMap5095, 0.58);
  for (const step of ["data_yaml", "train", "eval_val", "eval_test", "measure_noise"]) {
    assert.equal(setupBaselineAttemptsFor(stepStorePath, step), 1);
  }
});

test("resuming partway through re-runs only the steps that had not finished yet", () => {
  const partial: RunPythonModuleFn = (moduleName, args) => {
    if (moduleName === "train.data_yaml") return ok({ data_yaml_path: join(dir, "data.yaml") });
    if (moduleName === "train.trainer") return ok({ best_pt: join(dir, "weights", "best.pt") });
    throw new Error(`should not reach ${moduleName} in the partial run`);
  };

  assert.throws(() =>
    runSetupBaseline({
      ...BASE_OPTIONS(),
      championJsonPath,
      stepStorePath,
      marginMap5095: 0.02,
      runPythonModuleFn: partial
    })
  );

  assert.equal(setupBaselineAttemptsFor(stepStorePath, "data_yaml"), 1);
  assert.equal(setupBaselineAttemptsFor(stepStorePath, "train"), 1);
  assert.equal(setupBaselineAttemptsFor(stepStorePath, "eval_val"), 1); // attempted, but threw before marking done

  const { fn: resumeFn, calls: resumeCalls } = makeFakeRunner();
  const result = runSetupBaseline({
    ...BASE_OPTIONS(),
    championJsonPath,
    stepStorePath,
    marginMap5095: 0.02,
    runPythonModuleFn: resumeFn
  });

  // data_yaml and train were already done; only eval_val onward ran again.
  assert.deepEqual(
    resumeCalls.map(([moduleName]) => moduleName),
    ["eval.evaluate", "eval.evaluate", "scripts.measure_noise"]
  );
  assert.equal(result.baselineTestMap5095, 0.58);
});

test("fails loudly when CHAMPION_MARGIN_MAP50_95 does not exceed the measured noise floor", () => {
  const { fn } = makeFakeRunner({ noiseFloor: 0.05 });
  assert.throws(
    () =>
      runSetupBaseline({
        ...BASE_OPTIONS(),
        championJsonPath,
        stepStorePath,
        marginMap5095: 0.05, // equal to the noise floor: must be rejected (strictly greater required)
        runPythonModuleFn: fn
      }),
    SetupBaselineError
  );
  // The measure_noise step is NOT marked done: the margin failure must be retried, not silently
  // treated as finished.
  assert.equal(setupBaselineAttemptsFor(stepStorePath, "measure_noise"), 1);
  const champion = readChampionJson(championJsonPath);
  assert.equal(champion.baselineSetupCompletedAt, undefined);
});
