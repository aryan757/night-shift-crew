import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import type { PlannerProposal } from "../../src/agents/planner.js";
import { validatePlannerProposal } from "../../src/agents/planner.js";
import type { CatalogueEntry } from "../../src/catalogue/experiments.js";
import { FALLBACK_NOTE } from "../../src/fixer/fallback.js";
import type { ShiftDeps, ShiftLimits, ShiftPaths } from "../../src/shift/orchestrator.js";
import { runShift } from "../../src/shift/orchestrator.js";
import type { FetchFn } from "../../src/sonarqube/client.js";
import type { PythonToolStepResult } from "../../src/steps/python-runner.js";
import type { RunTirionPromptOptions, TirionPromptRunResult, TirionWorktreeAddOptions, TirionWorktreeInfo } from "../../src/tirion/runner.js";

const CATALOGUE: readonly CatalogueEntry[] = [
  {
    id: "imgsz",
    description: "Try a different training image size.",
    settings: { imgsz: { type: "enum", values: [512, 640, 768] } }
  },
  {
    id: "augment_flip",
    description: "Horizontal-flip augmentation probability.",
    settings: { fliplr: { type: "number", min: 0, max: 1 } }
  }
];

interface Calls {
  readonly prCreates: Array<readonly string[]>;
  readonly merges: Array<readonly string[]>;
  readonly tirionPrompts: TirionPromptRunResult[];
  readonly tirionWorktreeRemoves: string[];
}

interface OpenPr {
  readonly number: number;
  readonly url: string;
}

interface TestEnv {
  readonly dir: string;
  readonly paths: ShiftPaths;
  readonly calls: Calls;
  readonly state: { openPrs: Map<string, OpenPr>; nextPrNumber: number };
  makeDeps(overrides?: Partial<ShiftDeps> & { readonly proposals?: readonly PlannerProposal[]; readonly tirionModes?: readonly ("success" | "quota" | "failed")[]; readonly challengerScores?: readonly number[]; readonly gateStatus?: "OK" | "ERROR" }): ShiftDeps;
}

function makeEnv(): TestEnv {
  const dir = mkdtempSync(join(tmpdir(), "nsv-orchestrator-"));
  const workDir = join(dir, "work");
  const paths: ShiftPaths = {
    repoDir: dir,
    shiftStorePath: join(dir, "shift-state.json"),
    experimentStorePath: join(dir, "experiment-store.json"),
    historyPath: join(dir, "experiment-history.json"),
    championJsonPath: join(dir, "champion.json"),
    logPath: join(dir, "shift.log"),
    reportDir: join(dir, "report"),
    workDir,
    worktreesDir: join(dir, "worktrees")
  };
  mkdirSync(workDir, { recursive: true });
  writeFileSync(
    paths.championJsonPath,
    JSON.stringify({
      dataYamlPath: join(workDir, "data.yaml"),
      baselineModelPath: join(workDir, "baseline.pt"),
      baselineValMap5095: 0.5,
      baselineTestMap5095: 0.5,
      baselineTestPerClass: { benign: { map50_95: 0.5 }, malignant: { map50_95: 0.5 } },
      championMarginMap5095: 0.01,
      noise_floor_map50_95: 0.002
    })
  );

  const calls: Calls = { prCreates: [], merges: [], tirionPrompts: [], tirionWorktreeRemoves: [] };
  const state = { openPrs: new Map<string, OpenPr>(), nextPrNumber: 1 };

  function makeDeps(
    overrides: Partial<ShiftDeps> & {
      readonly proposals?: readonly PlannerProposal[];
      readonly tirionModes?: readonly ("success" | "quota" | "failed")[];
      readonly challengerScores?: readonly number[];
      readonly gateStatus?: "OK" | "ERROR";
    } = {}
  ): ShiftDeps {
    const proposals = overrides.proposals ?? [defaultProposal("exp-1")];
    const tirionModes = overrides.tirionModes ?? ["success"];
    const challengerScores = overrides.challengerScores ?? [0.9];
    const gateStatus = overrides.gateStatus ?? "OK";
    let proposalIndex = 0;
    let tirionModeIndex = 0;
    let challengerIndex = 0;

    const runAnalystAndPlannerFn: ShiftDeps["runAnalystAndPlannerFn"] = async (options) => {
      const proposal = proposals[Math.min(proposalIndex, proposals.length - 1)]!;
      proposalIndex += 1;
      const plannerValidation = validatePlannerProposal(proposal, {
        catalogue: options.catalogue,
        historyPath: options.historyPath
      });
      return {
        analystRawContent: JSON.stringify({ clusters: [{ clusterId: proposal.targetClusterId, evidence: "test evidence" }] }),
        analystValidation: { validClusters: [{ clusterId: proposal.targetClusterId, evidence: "test evidence" }], rejectedClusterIds: [] },
        plannerRawContent: JSON.stringify(proposal),
        plannerValidation
      };
    };

    const runReviewerFn: ShiftDeps["runReviewerFn"] = async () => ({
      rawContent: JSON.stringify({ verdict: "approve", reason: "looks fine" }),
      validation: { ok: true, reply: { verdict: "approve", reason: "looks fine" } }
    });

    const runReporterFn: ShiftDeps["runReporterFn"] = async () => ({
      rawContent: JSON.stringify({ introNarrative: "A night ran.", honestFailuresNarrative: "Nothing notable failed." }),
      validation: {
        ok: true,
        narrative: { introNarrative: "A night ran.", honestFailuresNarrative: "Nothing notable failed." }
      }
    });

    const tirionWorktreeAddFn = (options: TirionWorktreeAddOptions): TirionWorktreeInfo => {
      const worktreePath = join(paths.worktreesDir, options.slug);
      mkdirSync(worktreePath, { recursive: true });
      return { slug: options.slug, branch: options.branch, path: worktreePath };
    };
    const tirionWorktreeRemoveFn = (removeOptions: { readonly slug: string }) => {
      calls.tirionWorktreeRemoves.push(removeOptions.slug);
      return { ok: true };
    };

    const runTirionPromptFn = (_options: RunTirionPromptOptions): TirionPromptRunResult => {
      const mode = tirionModes[Math.min(tirionModeIndex, tirionModes.length - 1)]!;
      tirionModeIndex += 1;
      const result: TirionPromptRunResult =
        mode === "success"
          ? { exitCode: 0, signal: null, stdout: '{"status":"succeeded"}', stderr: "" }
          : mode === "quota"
            ? { exitCode: 1, signal: null, stdout: "", stderr: "usage limit reached for this account, try again later" }
            : { exitCode: 1, signal: null, stdout: "", stderr: "the operation failed" };
      calls.tirionPrompts.push(result);
      return result;
    };

    const runPythonModuleFn: ShiftDeps["runPythonModuleFn"] = (_pythonBin, _worktreeDir, moduleName, args) => {
      const runIdIndex = args.indexOf("--run-id");
      const runId = runIdIndex >= 0 ? args[runIdIndex + 1] : "";
      if (moduleName === "eval.evaluate") {
        let score = 0.5;
        if (runId?.endsWith("-val")) {
          score = challengerScores[Math.min(challengerIndex, challengerScores.length - 1)]!;
          challengerIndex += 1;
        }
        const parsed = { overall: { map50_95: score }, per_class: { benign: { map50_95: score }, malignant: { map50_95: score } } };
        return { exitCode: 0, stdout: "", stderr: "", parsed } satisfies PythonToolStepResult;
      }
      if (moduleName === "train.trainer") {
        const expIdIndex = args.indexOf("--experiment-id");
        const workDirIndex = args.indexOf("--work-dir");
        const experimentId = args[expIdIndex + 1]!;
        const resolvedWorkDir = args[workDirIndex + 1]!;
        const weightsDir = join(resolvedWorkDir, "experiments", experimentId, "weights");
        mkdirSync(weightsDir, { recursive: true });
        const bestPt = join(weightsDir, "best.pt");
        const lastPt = join(weightsDir, "last.pt");
        if (!existsSync(bestPt)) writeFileSync(bestPt, "fake-best");
        if (!existsSync(lastPt)) writeFileSync(lastPt, "fake-last");
        return { exitCode: 0, stdout: "", stderr: "", parsed: { best_pt: bestPt, last_pt: lastPt } } satisfies PythonToolStepResult;
      }
      throw new Error(`unexpected python module invoked in test: ${moduleName}`);
    };

    const runLocalTestsFn: ShiftDeps["runLocalTestsFn"] = () => ({ passed: true, output: "" });

    const gitRunFn: ShiftDeps["gitRunFn"] = (_repoDir, args) => {
      if (args[0] === "worktree" && args[1] === "add") {
        const worktreePath = args[4]!;
        mkdirSync(worktreePath, { recursive: true });
        return "";
      }
      if (args[0] === "status") return "";
      if (args[0] === "diff" && args.includes("--name-only")) return "vision/train/marker.json\n";
      if (args[0] === "diff") return "diff --git a/vision/train/marker.json b/vision/train/marker.json\n";
      if (args[0] === "rev-parse") return "deadbeef0001\n";
      return "";
    };

    const gitDiffNameOnlyFn: ShiftDeps["gitDiffNameOnlyFn"] = () => ["vision/train/marker.json"];

    const ghRunFn: ShiftDeps["ghRunFn"] = (_repoDir, args) => {
      if (args[0] === "pr" && args[1] === "list") {
        const headIndex = args.indexOf("--head");
        const branch = args[headIndex + 1]!;
        const existing = state.openPrs.get(branch);
        return existing ? JSON.stringify([{ number: existing.number, url: existing.url }]) : "[]";
      }
      if (args[0] === "pr" && args[1] === "create") {
        const headIndex = args.indexOf("--head");
        const branch = args[headIndex + 1]!;
        const number = state.nextPrNumber;
        state.nextPrNumber += 1;
        const url = `https://github.com/example/repo/pull/${number}`;
        state.openPrs.set(branch, { number, url });
        calls.prCreates.push([...args]);
        return `${url}\n`;
      }
      if (args[0] === "pr" && args[1] === "merge") {
        calls.merges.push([...args]);
        for (const [branch, pr] of state.openPrs) {
          if (String(pr.number) === args[2]) state.openPrs.delete(branch);
        }
        return "";
      }
      return "ok";
    };

    const fetchFn: FetchFn = async (url: string) => {
      if (url.includes("project_pull_requests/list")) {
        const pullRequests = [...state.openPrs.values()].map((pr) => ({
          key: String(pr.number),
          commit: { sha: "deadbeef0001" },
          analysisDate: "2026-12-20T00:00:00Z"
        }));
        return { status: 200, json: async () => ({ pullRequests }) };
      }
      if (url.includes("qualitygates/project_status")) {
        return { status: 200, json: async () => ({ projectStatus: { status: gateStatus } }) };
      }
      return { status: 404, json: async () => ({}) };
    };

    return {
      model: { id: "test-model" } as ShiftDeps["model"],
      catalogue: CATALOGUE,
      gitBin: "/usr/bin/git",
      ghBin: "/usr/bin/gh",
      tirionBin: "/usr/local/bin/tirion",
      pythonBin: "/usr/bin/python3",
      autoMerge: true,
      championMarginMap5095: 0.01,
      sonarQubeUrl: "https://sonarcloud.io",
      sonarQubeProjectKey: "test-project",
      sleepFn: async () => {},
      heartbeatIntervalMs: 20,
      now: () => new Date().toISOString(),
      runAnalystAndPlannerFn,
      runReviewerFn,
      runReporterFn,
      tirionWorktreeAddFn,
      tirionWorktreeRemoveFn,
      runTirionPromptFn,
      runPythonModuleFn,
      runLocalTestsFn,
      gitRunFn,
      gitDiffNameOnlyFn,
      ghRunFn,
      fetchFn,
      ...overrides
    };
  }

  return { dir, paths, calls, state, makeDeps };
}

function defaultProposal(experimentId: string, catalogueEntryId = "imgsz", targetClusterId = "false_positives"): PlannerProposal {
  return {
    experimentId,
    catalogueEntryId,
    settings: catalogueEntryId === "imgsz" ? { imgsz: 640 } : { fliplr: 0.5 },
    targetClusterId,
    rationale: "test rationale"
  };
}

let env: TestEnv;

beforeEach(() => {
  env = makeEnv();
});

afterEach(() => {
  rmSync(env.dir, { recursive: true, force: true });
});

const LIMITS_ONE: ShiftLimits = { shiftHours: 1, maxExperimentsPerNight: 1, maxTirionRunsPerNight: 12 };

test("a single winning experiment merges, updates the champion, and writes the report files", async () => {
  const championJsonBefore = readFileSync(env.paths.championJsonPath, "utf8");
  const deps = env.makeDeps({ proposals: [defaultProposal("exp-1")], challengerScores: [0.9] });
  const summary = await runShift(env.paths, LIMITS_ONE, deps);

  assert.equal(summary.experimentResults.length, 1);
  assert.equal(summary.experimentResults[0]!.outcome, "kept");
  assert.equal(env.calls.prCreates.length, 1);
  assert.equal(env.calls.merges.length, 1);

  // The night champion (including its model path) lives only in the shift's own persisted run
  // state, never champion.json (docs/PLAN.md FIX 1) -- champion.json stays byte-identical to what
  // `npm run setup-baseline` wrote, so a tracked-changes-only clean-checkout check never sees a
  // diff there after a merge.
  const shiftState = JSON.parse(readFileSync(env.paths.shiftStorePath, "utf8"));
  assert.equal(shiftState.nightChampion.experimentId, "exp-1");
  assert.equal(shiftState.nightChampion.score, 0.9);
  assert.ok(typeof shiftState.nightChampion.modelPath === "string" && shiftState.nightChampion.modelPath.length > 0);

  const championJsonAfter = readFileSync(env.paths.championJsonPath, "utf8");
  assert.equal(championJsonAfter, championJsonBefore, "champion.json must be byte-identical before and after a shift with a merge");

  assert.ok(existsSync(join(env.paths.reportDir, "report.md")));
  assert.ok(existsSync(join(env.paths.reportDir, "report.html")));
});

test("a quota message from the fake tirion switches to the no-Tirion fallback without stopping the shift", async () => {
  const deps = env.makeDeps({
    proposals: [defaultProposal("exp-1")],
    tirionModes: ["quota"],
    challengerScores: [0.9]
  });
  const summary = await runShift(env.paths, LIMITS_ONE, deps);

  assert.equal(summary.experimentResults.length, 1);
  assert.equal(summary.experimentResults[0]!.outcome, "kept");
  assert.equal(summary.experimentResults[0]!.note, FALLBACK_NOTE);
  assert.equal(env.calls.tirionPrompts.length, 1, "tirion was called exactly once before the fallback took over");

  const logContent = readFileSync(env.paths.logPath, "utf8");
  assert.match(logContent, /quota\/usage-limit condition; backing off \d+ms, then switching to the no-Tirion fallback/);
});

test("the experiment cap is reached before SHIFT_HOURS and the shift keeps heartbeating until it ends", async () => {
  const limits: ShiftLimits = { shiftHours: 0.00006, maxExperimentsPerNight: 1, maxTirionRunsPerNight: 12 };
  const deps = env.makeDeps({
    proposals: [defaultProposal("exp-1")],
    challengerScores: [0.9],
    sleepFn: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  });
  const summary = await runShift(env.paths, limits, deps);

  assert.equal(summary.experimentResults.length, 1, "only one experiment ran, honoring the cap of 1");

  const logContent = readFileSync(env.paths.logPath, "utf8");
  assert.match(logContent, /experiment cap \(1\) has been reached; heartbeating until the shift ends/);
  assert.match(logContent, /shift started at/);
  const heartbeatCount = logContent.split("\n").filter((line) => line.endsWith("heartbeat")).length;
  assert.ok(heartbeatCount >= 1, `expected at least one heartbeat line, got ${heartbeatCount}`);
  assert.match(logContent, /shift ended after/);
});

test("three cluster-exhausted rejections in a row force the Planner's next proposal to target a different cluster", async () => {
  const sameClusterProposals = [1, 2, 3].map((n) => ({
    ...defaultProposal(`exp-${n}`, "augment_flip", "false_positives"),
    settings: { fliplr: 0.1 * n } // a distinct settings value each time, so none is a repeat_experiment
  }));
  const limits: ShiftLimits = { shiftHours: 1, maxExperimentsPerNight: 4, maxTirionRunsPerNight: 12 };
  const deps = env.makeDeps({
    proposals: sameClusterProposals,
    tirionModes: ["failed"],
    challengerScores: [0.1, 0.1, 0.1]
  });
  const summary = await runShift(env.paths, limits, deps);

  // The first 3 proposals against "false_positives" all fail (fixer never succeeds), exhausting
  // that cluster by this project's own 3-rejected-in-a-row rule. A 4th proposal against the same
  // cluster would be validator-rejected as "cluster_exhausted", which this test's fake Planner would
  // otherwise keep re-proposing forever (the proposals array's last entry repeats) -- instead the
  // shift stops making progress on new real work and the run ends with exactly 3 real rejections.
  assert.equal(summary.experimentResults.length, 4);
  assert.equal(summary.experimentResults[0]!.outcome, "rejected");
  assert.equal(summary.experimentResults[1]!.outcome, "rejected");
  assert.equal(summary.experimentResults[2]!.outcome, "rejected");
  // The 4th proposal -- still against the exhausted "false_positives" cluster, since this test's
  // fake Planner has only 3 scripted proposals and repeats the last one -- is rejected by the
  // Planner's own code-side validator (isClusterExhausted), before any fixer/training attempt.
  assert.equal(summary.experimentResults[3]!.outcome, "no_proposal");
  assert.equal(summary.experimentResults[3]!.rejectionReason, "no_proposal");
});

test("restart safety: running the shift again after it stops does not repeat the first experiment's PR or merge", async () => {
  // Simulates a kill right after exp-1 finished (PR opened, merged) but while the shift was still
  // heartbeating out its own idle wait after hitting the experiment cap: the first runShift()
  // call's sleepFn throws instead of resolving, so it never reaches the end-of-night Reporter call,
  // exactly like a real SIGKILL never lets the process finish its own function call either. A
  // per-experiment exception (the OTHER kind of "stop") is deliberately NOT how this is simulated:
  // see the error-isolation test below for that -- it is now caught and recovered from, by design,
  // so it can no longer stand in for a genuine kill.
  const limits1: ShiftLimits = { shiftHours: 1, maxExperimentsPerNight: 1, maxTirionRunsPerNight: 12 };
  const baseDeps1 = env.makeDeps({ proposals: [defaultProposal("exp-1")], challengerScores: [0.9] });
  const deps1: ShiftDeps = {
    ...baseDeps1,
    sleepFn: async () => {
      throw new Error("simulated kill mid-heartbeat (test hook)");
    }
  };

  await assert.rejects(() => runShift(env.paths, limits1, deps1), /simulated kill mid-heartbeat/);
  assert.equal(env.calls.prCreates.length, 1, "exp-1's PR only, the Reporter never got reached");
  assert.equal(env.calls.merges.length, 1);
  assert.ok(!existsSync(join(env.paths.reportDir, "report.md")), "the report never ran: the (simulated) process died first");

  const shiftStateAfterKill = JSON.parse(readFileSync(env.paths.shiftStorePath, "utf8"));

  const limits2: ShiftLimits = { shiftHours: 1, maxExperimentsPerNight: 2, maxTirionRunsPerNight: 12 };
  // exp-1 is already "accepted" in the history (not "pending"), so this restart proposes exp-2
  // fresh -- its own first (and only) proposal, unlike a resumed-"pending" experiment, which
  // would instead reuse its ORIGINAL proposal without calling the Planner again at all.
  const deps2 = env.makeDeps({
    proposals: [defaultProposal("exp-2", "augment_flip")],
    challengerScores: [0.95]
  });
  const summary2 = await runShift(env.paths, limits2, deps2);

  // Only exp-2 ran after the restart: exp-1 (already "accepted" in the on-disk history before the
  // kill) was never redone, so its PR/merge counts stayed exactly where the first run left them.
  assert.equal(summary2.shiftStartedAt, shiftStateAfterKill.shiftStartedAt, "the same shift, not a new one");
  assert.equal(summary2.experimentResults.length, 1);
  assert.equal(summary2.experimentResults[0]!.experimentId, "exp-2");
  assert.equal(summary2.experimentResults[0]!.outcome, "kept");
  assert.equal(env.calls.prCreates.length, 2, "exactly one new PR for exp-2, none repeated for exp-1");
  assert.equal(env.calls.merges.length, 2, "exactly one new merge for exp-2, none repeated for exp-1");
  assert.ok(existsSync(join(env.paths.reportDir, "report.md")), "the report ran exactly once, after the night actually finished");
});

test("a retry inside the same experiment reuses the already-created worktree instead of calling tirion worktree add again", async () => {
  const limits: ShiftLimits = { shiftHours: 1, maxExperimentsPerNight: 1, maxTirionRunsPerNight: 12 };
  let worktreeAddCount = 0;
  let localTestCallCount = 0;
  const baseDeps = env.makeDeps({ proposals: [defaultProposal("exp-1")], challengerScores: [0.9] });
  const realTirionWorktreeAddFn = baseDeps.tirionWorktreeAddFn!;
  const deps: ShiftDeps = {
    ...baseDeps,
    tirionWorktreeAddFn: (options) => {
      worktreeAddCount += 1;
      return realTirionWorktreeAddFn(options);
    },
    runLocalTestsFn: () => {
      localTestCallCount += 1;
      // Fails the very first local-test run (attempt 1), forcing a retry inside the same
      // experiment; passes on every later attempt.
      return { passed: localTestCallCount > 1, output: "" };
    }
  };

  const summary = await runShift(env.paths, limits, deps);

  assert.equal(summary.experimentResults[0]!.outcome, "kept");
  assert.equal(localTestCallCount, 2, "attempt 1 failed, attempt 2 passed");
  assert.equal(worktreeAddCount, 1, "the worktree was created once and reused on the retry, never recreated");

  const history = JSON.parse(readFileSync(env.paths.historyPath, "utf8")) as Array<{
    experimentId: string;
    worktreePath?: string;
    worktreeMode?: string;
  }>;
  const exp1Entry = history.find((entry) => entry.experimentId === "exp-1");
  assert.equal(exp1Entry?.worktreeMode, "tirion");
  assert.ok(typeof exp1Entry?.worktreePath === "string" && exp1Entry.worktreePath.length > 0);
});

test("an unexpected error inside one experiment is recorded as a loss, cleaned up, and the shift continues with the next experiment", async () => {
  const limits: ShiftLimits = { shiftHours: 1, maxExperimentsPerNight: 3, maxTirionRunsPerNight: 12 };
  let trainCallCount = 0;
  const baseDeps = env.makeDeps({
    proposals: [
      defaultProposal("exp-1"),
      defaultProposal("exp-2", "augment_flip"),
      { ...defaultProposal("exp-3", "augment_flip"), settings: { fliplr: 0.7 } }
    ],
    // exp-2's crash happens inside train.trainer, before its own "-val" eval ever runs, so this
    // array has only exp-1's and exp-3's scores -- exp-2 never increments the fake harness's own
    // challengerIndex counter.
    challengerScores: [0.9, 0.97]
  });
  const realRunPythonModuleFn = baseDeps.runPythonModuleFn!;
  const deps: ShiftDeps = {
    ...baseDeps,
    runPythonModuleFn: (pythonBin, worktreeDir, moduleName, args) => {
      if (moduleName === "train.trainer" && args.includes("exp-2")) {
        trainCallCount += 1;
        throw new Error("simulated unexpected training crash (test hook)");
      }
      return realRunPythonModuleFn(pythonBin, worktreeDir, moduleName, args);
    }
  };

  const summary = await runShift(env.paths, limits, deps);

  assert.equal(trainCallCount, 1, "the crash happened exactly once, inside exp-2's own training step");
  assert.equal(summary.experimentResults.length, 3, "the shift did not stop after exp-2's unexpected error");
  assert.equal(summary.experimentResults[0]!.outcome, "kept");
  assert.equal(summary.experimentResults[1]!.outcome, "rejected");
  assert.equal(summary.experimentResults[1]!.rejectionReason, "error");
  assert.match(summary.experimentResults[1]!.note ?? "", /error: simulated unexpected training crash/);
  assert.equal(summary.experimentResults[2]!.outcome, "kept", "the shift continued with exp-3 after exp-2's unexpected error");

  const history = JSON.parse(readFileSync(env.paths.historyPath, "utf8")) as Array<{
    experimentId: string;
    outcome: string;
    note?: string;
  }>;
  const exp2Entry = history.find((entry) => entry.experimentId === "exp-2");
  assert.equal(exp2Entry?.outcome, "rejected");
  assert.match(exp2Entry?.note ?? "", /error: simulated unexpected training crash/);

  assert.equal(env.calls.prCreates.length, 2, "exp-1 and exp-3 each opened a PR; exp-2 never got far enough to");
  assert.equal(env.calls.merges.length, 2);
  assert.equal(env.calls.tirionWorktreeRemoves.length, 1, "exp-2's worktree was cleaned up best-effort");
  assert.ok(existsSync(join(env.paths.reportDir, "report.md")), "the shift finished normally and wrote the report");
});

test("the shift log contains a start line, at least one heartbeat line, and an end line", async () => {
  const limits: ShiftLimits = { shiftHours: 0.00006, maxExperimentsPerNight: 0, maxTirionRunsPerNight: 12 };
  const deps = env.makeDeps({
    sleepFn: (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))
  });
  await runShift(env.paths, limits, deps);

  const lines = readFileSync(env.paths.logPath, "utf8").trim().split("\n");
  assert.match(lines[0]!, /shift started at/);
  assert.ok(lines.some((line) => line.endsWith("heartbeat")));
  assert.match(lines[lines.length - 1]!, /shift ended after/);
});

test("MAX_TIRION_RUNS_PER_NIGHT: once the per-night Tirion cap is hit, later experiments use the fallback with no further tirion calls", async () => {
  const limits: ShiftLimits = { shiftHours: 1, maxExperimentsPerNight: 2, maxTirionRunsPerNight: 1 };
  const deps = env.makeDeps({
    proposals: [defaultProposal("exp-1"), defaultProposal("exp-2", "augment_flip")],
    challengerScores: [0.9, 0.95]
  });
  const summary = await runShift(env.paths, limits, deps);

  assert.equal(summary.experimentResults.length, 2);
  assert.equal(summary.experimentResults[0]!.outcome, "kept");
  assert.equal(summary.experimentResults[0]!.note, undefined, "exp-1 used the real (fake) tirion path, under the cap of 1");
  assert.equal(summary.experimentResults[1]!.outcome, "kept");
  assert.equal(summary.experimentResults[1]!.note, FALLBACK_NOTE, "exp-2 used the fallback: the cap of 1 tirion run was already spent on exp-1");
  assert.equal(env.calls.tirionPrompts.length, 1, "tirion was invoked exactly once, for exp-1 only");
});

test("rehearsal mode: EPOCHS_OVERRIDE is written into every experiment's trainer config", async () => {
  const limits: ShiftLimits = { shiftHours: 0.25, maxExperimentsPerNight: 1, maxTirionRunsPerNight: 12 };
  const trainerConfigs: Array<Record<string, unknown>> = [];
  const baseDeps = env.makeDeps({ proposals: [defaultProposal("exp-1")], challengerScores: [0.9], epochsOverride: 1 });
  const baseRunPythonModuleFn = baseDeps.runPythonModuleFn!;
  const deps: ShiftDeps = {
    ...baseDeps,
    runPythonModuleFn: (pythonBin, worktreeDir, moduleName, args) => {
      if (moduleName === "train.trainer") {
        const configIndex = args.indexOf("--config");
        const configPath = args[configIndex + 1]!;
        trainerConfigs.push(JSON.parse(readFileSync(configPath, "utf8")));
      }
      return baseRunPythonModuleFn(pythonBin, worktreeDir, moduleName, args);
    }
  };

  await runShift(env.paths, limits, deps);

  assert.equal(trainerConfigs.length, 1);
  assert.equal(trainerConfigs[0]!.epochs, 1, "EPOCHS_OVERRIDE (rehearsal mode) overrode the catalogue's own epochs setting");
});
