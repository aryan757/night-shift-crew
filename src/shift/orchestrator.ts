/**
 * The real per-experiment Omega workflow (docs/PLAN.md Milestone 10): Evaluator -> Analyst ->
 * Planner (+validator) -> Fixer (Tirion, or the no-Tirion fallback) -> commit-all + diff guard ->
 * Reviewer (up to 2 retries) -> Trainer (worktree-sourced) -> Judge -> PR + SonarQube gate -> merge
 * or leave open, repeated until `SHIFT_HOURS` has passed, then the Reporter. Wires together every
 * module earlier milestones already built and tested; this file is the first place they are called
 * end to end for real.
 *
 * Every external effect (git/gh/tirion subprocesses, python subprocesses, HTTP, sleeping, the
 * current time) is an injectable function on `ShiftDeps`, defaulting to the real implementation; the
 * keyless integration tests (`test/shift/orchestrator.test.ts`) inject fakes for every one of them,
 * so no automated test here spends a real API key, a real Tirion run, or real training time.
 *
 * Restart safety: the shift's own start time and round count live in `shift-store.ts` (unchanged by
 * a restart, since `initShiftState` only creates a fresh state when none exists). Which experiment to
 * work on next is decided from the on-disk experiment history (`experiment-history.ts`), not an
 * in-memory counter: a `"pending"` entry (one whose outcome was never recorded because the process
 * died mid-experiment) is resumed with its ORIGINAL proposal, never re-proposed, and its worktree,
 * branch and PR are reused by name rather than re-created, so a kill-and-restart never opens a
 * second PR for the same experiment id. A finished (merged or rejected) experiment is never redone.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ModelProvider } from "@future-agi/omega-core";

import { buildCatalogueSummary } from "../agents/catalogue-summary.js";
import { buildClassMetricsSummary, type EvalMetricsSummary } from "../agents/class-metrics-summary.js";
import { runAnalystAndPlanner, type RunAnalystAndPlannerOptions, type RunAnalystAndPlannerResult } from "../agents/pipeline.js";
import { parsePlannerContent } from "../agents/planner.js";
import type { PlannerProposal } from "../agents/planner.js";
import {
  buildReportHtml,
  buildReportMarkdown,
  buildReporterPromptSummary,
  narrativeToRender,
  runChampionTestSplitOnce,
  runReporter,
  type ReportData,
  type ReportExperimentEntry,
  type RunReporterOptions,
  type RunReporterResult
} from "../agents/reporter.js";
import { runReviewer, type RunReviewerOptions, type RunReviewerResult } from "../agents/reviewer.js";
import { commitAllWorktreeChanges, runDiffGuard, type GitDiffNameOnlyFn } from "../allowlist/diff-guard.js";
import type { CatalogueEntry } from "../catalogue/experiments.js";
import { readChampionJson } from "../checkpoint/champion-json.js";
import { getAttempts, isStepDone, markStepDone, recordAttempt } from "../checkpoint/experiment-store.js";
import {
  readExperimentHistory,
  readExperimentWorktree,
  recordExperimentError,
  recordExperimentOutcome,
  recordExperimentWorktreePath,
  recordProposedExperiment,
  type ExperimentHistoryEntry
} from "../checkpoint/experiment-history.js";
import {
  initShiftState,
  readShiftState,
  recordNightChampion,
  recordRoundCompleted
} from "../checkpoint/shift-store.js";
import { FALLBACK_NOTE, writeFallbackConfig } from "../fixer/fallback.js";
import {
  headCommitSha,
  openOrReusePullRequest,
  pushBranch,
  type GhRunFn,
  type GitRunFn,
  type PullRequestInfo
} from "../git/branch-pr.js";
import { applyMergeDecision, shouldMerge, type MergeDecisionInputs } from "../git/merge.js";
import { backoffDelayMs } from "./backoff.js";
import { appendLogLine, HEARTBEAT_INTERVAL_MS, logShiftEnded, logShiftStarted, logStep, startHeartbeat } from "./log.js";
import { waitForPullRequestQualityGate, type FetchFn } from "../sonarqube/client.js";
import { judgeExperiment } from "../steps/judge.js";
import { runPythonModule, type PythonToolStepResult } from "../steps/python-runner.js";
import {
  buildTirionPrompt,
  classifyTirionResult,
  findWorktreeEntry,
  runTirionPrompt,
  tirionWorktreeAdd,
  tirionWorktreeList,
  tirionWorktreeRemove,
  type RunTirionPromptOptions,
  type TirionPromptRunResult,
  type TirionWorktreeAddOptions,
  type TirionWorktreeInfo,
  type TirionWorktreeListOptions,
  type TirionWorktreeRemoveOptions
} from "../tirion/runner.js";

export interface ShiftPaths {
  readonly repoDir: string;
  readonly shiftStorePath: string;
  readonly experimentStorePath: string;
  readonly historyPath: string;
  readonly championJsonPath: string;
  readonly logPath: string;
  readonly reportDir: string;
  readonly workDir: string;
  readonly worktreesDir: string;
}

export interface ShiftLimits {
  readonly shiftHours: number;
  readonly maxExperimentsPerNight: number;
  readonly maxTirionRunsPerNight: number;
}

export type RunPythonModuleFn = (
  pythonBin: string,
  worktreeDir: string,
  moduleName: string,
  args: readonly string[]
) => PythonToolStepResult;

export type RunLocalTestsFn = (worktreeDir: string) => { readonly passed: boolean; readonly output: string };

export interface ShiftDeps {
  readonly model: ModelProvider;
  readonly catalogue: readonly CatalogueEntry[];
  readonly gitBin: string;
  readonly ghBin: string;
  readonly tirionBin: string;
  readonly pythonBin: string;
  readonly autoMerge: boolean;
  readonly championMarginMap5095: number;
  readonly sonarQubeUrl: string;
  readonly sonarQubeProjectKey: string;
  readonly mainBranch?: string;
  readonly epochsOverride?: number;
  readonly experimentTimeLimitMinutes?: number;
  readonly tirionTimeoutSeconds?: number;
  readonly tirionMaxModelRequests?: number;
  /** Milliseconds between heartbeat log lines; defaults to `HEARTBEAT_INTERVAL_MS` (5 minutes).
   * Tests override this to a small value so a short, real `shiftHours` observes at least one
   * heartbeat tick within the test's own real (short) wall-clock run time. */
  readonly heartbeatIntervalMs?: number;
  readonly now?: () => string;
  readonly gitRunFn?: GitRunFn;
  readonly ghRunFn?: GhRunFn;
  readonly fetchFn?: FetchFn;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly runPythonModuleFn?: RunPythonModuleFn;
  readonly runLocalTestsFn?: RunLocalTestsFn;
  readonly gitDiffNameOnlyFn?: GitDiffNameOnlyFn;
  readonly tirionWorktreeAddFn?: (options: TirionWorktreeAddOptions) => TirionWorktreeInfo;
  readonly tirionWorktreeListFn?: (options: TirionWorktreeListOptions) => unknown;
  readonly tirionWorktreeRemoveFn?: (options: TirionWorktreeRemoveOptions) => { readonly ok: boolean };
  readonly runTirionPromptFn?: (options: RunTirionPromptOptions) => TirionPromptRunResult;
  /** Overrides the real Analyst+Planner/Reviewer/Reporter agent-workflow calls. Every one defaults
   * to the real, already-tested implementation (run on `deps.model`); tests that do not need to
   * exercise the real Omega agentStep/scriptedModel plumbing inject a trivial fake instead, exactly
   * like every other external effect on this interface. */
  readonly runAnalystAndPlannerFn?: (options: RunAnalystAndPlannerOptions) => Promise<RunAnalystAndPlannerResult>;
  readonly runReviewerFn?: (options: RunReviewerOptions) => Promise<RunReviewerResult>;
  readonly runReporterFn?: (options: RunReporterOptions) => Promise<RunReporterResult>;
}

function nowIso(): string {
  return new Date().toISOString();
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** The minimal environment local tests run with: `PATH` and `HOME` (both needed for the Python
 * interpreter and its own temp/cache handling to work at all), and nothing else -- never the
 * shift's own full environment, which carries `OMEGA_MODEL`'s API key, `CHAMPION_MARGIN_MAP50_95`,
 * and every other `.env` setting. A real rehearsal found a local test (`measure_noise.py`'s own
 * stdout-exactness test) failing specifically because it inherited the shift's real
 * `CHAMPION_MARGIN_MAP50_95`, which happened to equal that test's fake noise floor; local tests
 * must never depend on, or be broken by, whatever the night's own configuration happens to be. */
export function minimalTestEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const minimal: NodeJS.ProcessEnv = {};
  if (env.PATH !== undefined) minimal.PATH = env.PATH;
  if (env.HOME !== undefined) minimal.HOME = env.HOME;
  return minimal;
}

export function defaultRunLocalTests(worktreeDir: string, pythonBin: string): { passed: boolean; output: string } {
  try {
    const output = execFileSync(pythonBin, ["-m", "pytest", "-q"], {
      cwd: join(worktreeDir, "vision"),
      encoding: "utf8",
      env: minimalTestEnv()
    });
    return { passed: true, output };
  } catch (error) {
    return { passed: false, output: String(error) };
  }
}

function resolveDeps(deps: ShiftDeps) {
  return {
    ...deps,
    now: deps.now ?? nowIso,
    mainBranch: deps.mainBranch ?? "main",
    gitRunFn: deps.gitRunFn,
    ghRunFn: deps.ghRunFn,
    fetchFn: deps.fetchFn,
    sleepFn: deps.sleepFn ?? defaultSleep,
    runPythonModuleFn: deps.runPythonModuleFn ?? ((pythonBin, worktreeDir, moduleName, args) => runPythonModule(pythonBin, worktreeDir, moduleName, args)),
    runLocalTestsFn: deps.runLocalTestsFn ?? ((worktreeDir: string) => defaultRunLocalTests(worktreeDir, deps.pythonBin)),
    gitDiffNameOnlyFn: deps.gitDiffNameOnlyFn,
    tirionWorktreeAddFn: deps.tirionWorktreeAddFn ?? tirionWorktreeAdd,
    tirionWorktreeListFn: deps.tirionWorktreeListFn ?? tirionWorktreeList,
    tirionWorktreeRemoveFn: deps.tirionWorktreeRemoveFn ?? tirionWorktreeRemove,
    runTirionPromptFn: deps.runTirionPromptFn ?? runTirionPrompt,
    tirionTimeoutSeconds: deps.tirionTimeoutSeconds ?? 1800,
    tirionMaxModelRequests: deps.tirionMaxModelRequests ?? 40,
    runAnalystAndPlannerFn: deps.runAnalystAndPlannerFn ?? runAnalystAndPlanner,
    runReviewerFn: deps.runReviewerFn ?? runReviewer,
    runReporterFn: deps.runReporterFn ?? runReporter,
    heartbeatIntervalMs: deps.heartbeatIntervalMs ?? HEARTBEAT_INTERVAL_MS
  };
}

type ResolvedDeps = ReturnType<typeof resolveDeps>;

/** Creates (or reuses, on a retry or a restart) the git worktree + branch for `experimentId`:
 * via `tirion worktree add` on the real Fixer path, or a plain `git worktree add -b` on the
 * no-Tirion fallback path (which never calls Tirion at all).
 *
 * `tirion worktree add` creates its worktrees under its own fixed location
 * (`~/Tirion/Worktrees/<repo>/<slug>`), never at the path this project itself would have guessed
 * (`worktreePath`, under `paths.worktreesDir`) -- a real rehearsal found exactly this bug: checking
 * `existsSync(worktreePath)` against the WRONG path never found the already-created worktree, so a
 * retry called `tirion worktree add` again for the same slug, which fails ("no worktree was
 * created: all 1 slug failed") and used to crash the whole shift. The real path `tirion worktree
 * add` returns is now persisted in the experiment history (`recordExperimentWorktreePath`) and
 * reused from there first; if that is missing (e.g. a kill right between a successful `add` and
 * this project recording it), `tirion worktree list --json` is asked for an existing worktree by
 * slug before a second `add` is ever attempted. */
function ensureWorktree(
  mode: "tirion" | "fallback",
  experimentId: string,
  branch: string,
  worktreePath: string,
  paths: ShiftPaths,
  deps: ResolvedDeps
): { readonly path: string } {
  const recorded = readExperimentWorktree(paths.historyPath, experimentId);
  if (recorded !== undefined && existsSync(recorded.worktreePath)) {
    return { path: recorded.worktreePath };
  }

  if (mode === "tirion") {
    try {
      const listResult = deps.tirionWorktreeListFn({ tirionBin: deps.tirionBin, repoDir: paths.repoDir });
      const found = findWorktreeEntry(listResult, experimentId);
      if (found !== undefined) {
        recordExperimentWorktreePath(paths.historyPath, experimentId, found.path, "tirion");
        return { path: found.path };
      }
    } catch {
      // tirion worktree list failing is not itself fatal here: fall through to creating a fresh one.
    }
    const info = deps.tirionWorktreeAddFn({
      tirionBin: deps.tirionBin,
      repoDir: paths.repoDir,
      slug: experimentId,
      fromRef: deps.mainBranch,
      branch
    });
    recordExperimentWorktreePath(paths.historyPath, experimentId, info.path, "tirion");
    return { path: info.path };
  }

  // The no-Tirion fallback's own plain `git worktree add`, created at a path THIS project
  // controls (worktreePath, under paths.worktreesDir), so existsSync against it is trustworthy.
  if (existsSync(worktreePath)) {
    return { path: worktreePath };
  }
  const gitRunFn =
    deps.gitRunFn ?? ((repoDir: string, args: readonly string[]) => execFileSync(deps.gitBin, [...args], { cwd: repoDir, encoding: "utf8" }));
  gitRunFn(paths.repoDir, ["worktree", "add", "-b", branch, worktreePath, deps.mainBranch]);
  recordExperimentWorktreePath(paths.historyPath, experimentId, worktreePath, "fallback");
  return { path: worktreePath };
}

/** Best-effort extraction of a Planner proposal's own fields from its raw (unvalidated) reply text,
 * used only to record a well-formed-but-rejected proposal (a repeat, or a cluster-exhaustion
 * rejection) to the experiment history so cluster exhaustion counting stays meaningful; a reply with
 * no recognizable proposal shape returns `undefined`, and nothing is recorded for it. */
function extractProposalFieldsForHistory(
  rawContent: string
):
  | {
      readonly catalogueEntryId: string;
      readonly settings: Readonly<Record<string, unknown>>;
      readonly targetClusterId: string;
      readonly rationale: string;
    }
  | undefined {
  let parsed: unknown;
  try {
    parsed = parsePlannerContent(rawContent);
  } catch {
    return undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
  const record = parsed as Record<string, unknown>;
  const { catalogueEntryId, settings, targetClusterId, rationale } = record;
  if (
    typeof catalogueEntryId !== "string" ||
    typeof settings !== "object" ||
    settings === null ||
    Array.isArray(settings) ||
    typeof targetClusterId !== "string" ||
    typeof rationale !== "string"
  ) {
    return undefined;
  }
  return { catalogueEntryId, settings: settings as Readonly<Record<string, unknown>>, targetClusterId, rationale };
}

export interface ExperimentResult {
  readonly experimentId: string;
  readonly outcome: "kept" | "rejected" | "needs_human" | "no_proposal";
  readonly rejectionReason?: ReportExperimentEntry["rejectionReason"];
  readonly valMap5095: number | null;
  readonly prUrl?: string;
  readonly note?: string;
}

interface RunOneExperimentOutcome {
  readonly result: ExperimentResult;
  readonly tirionRunsUsed: number;
}

/** The next experiment to work on: a `"pending"` history entry (a kill happened mid-experiment) is
 * resumed with its ORIGINAL proposal, never re-proposed; otherwise a fresh id and no proposal (the
 * caller runs the Analyst/Planner for it). */
function nextExperimentWork(
  historyPath: string
): { readonly experimentId: string; readonly resumedProposal?: PlannerProposal } {
  const history = readExperimentHistory(historyPath);
  const last = history[history.length - 1];
  if (last !== undefined && last.outcome === "pending") {
    return {
      experimentId: last.experimentId,
      resumedProposal: {
        experimentId: last.experimentId,
        catalogueEntryId: last.catalogueEntryId,
        settings: last.settings,
        targetClusterId: last.targetClusterId,
        rationale: last.rationale
      }
    };
  }
  return { experimentId: `exp-${history.length + 1}` };
}

/** How many real `tirion --prompt` invocations this night has already made, counted from the
 * experiment history: every entry without `note === FALLBACK_NOTE` used the real Tirion path once
 * (a conservative, restart-safe count, since it is read straight from disk rather than kept only in
 * memory). */
function countTirionRunsUsed(historyPath: string): number {
  const history = readExperimentHistory(historyPath);
  return history.filter((entry) => entry.note !== FALLBACK_NOTE && entry.outcome !== "pending").length;
}

function lastCheckpointPath(workDir: string, experimentId: string): string {
  return join(workDir, "experiments", experimentId, "weights", "last.pt");
}

function bestCheckpointPath(workDir: string, experimentId: string): string {
  return join(workDir, "experiments", experimentId, "weights", "best.pt");
}

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/** Runs one experiment end to end: Evaluator -> Analyst/Planner (skipped on resume, see
 * `nextExperimentWork`) -> Fixer (Tirion or fallback, up to 2 retries) -> commit-all + diff guard ->
 * local tests -> Reviewer -> Trainer (worktree-sourced) -> Judge -> PR + SonarQube gate -> merge or
 * leave open. Returns the Reporter-facing result and the updated count of real Tirion runs used
 * this night. */
async function runOneExperiment(
  experimentId: string,
  resumedProposal: PlannerProposal | undefined,
  paths: ShiftPaths,
  limits: ShiftLimits,
  deps: ResolvedDeps,
  tirionRunsUsedSoFar: number
): Promise<RunOneExperimentOutcome> {
  const log = (message: string): void => logStep(paths.logPath, `experiment ${experimentId}: ${message}`, deps.now);
  let tirionRunsUsed = tirionRunsUsedSoFar;

  let proposal = resumedProposal;
  if (proposal === undefined) {
    const champion = readChampionJson(paths.championJsonPath);
    // The current night champion's model path lives only in the shift's own persisted run state
    // (never champion.json -- see this module's docstring and docs/PLAN.md's FIX 1), falling back
    // to the setup-time baseline model when no experiment has won yet tonight.
    const nightChampion = readShiftState(paths.shiftStorePath)?.nightChampion ?? null;
    const modelPath = nightChampion?.modelPath ?? (champion.baselineModelPath as string | undefined);
    const dataYamlPath = champion.dataYamlPath as string | undefined;
    let errorReportSummary = "No prior evaluation available yet; propose a reasonable first experiment.";
    if (modelPath !== undefined && dataYamlPath !== undefined) {
      log("evaluator: evaluating the current champion on val");
      const evalResult = deps.runPythonModuleFn(deps.pythonBin, paths.repoDir, "eval.evaluate", [
        "--model-path",
        modelPath,
        "--data-yaml",
        dataYamlPath,
        "--run-id",
        `${experimentId}-analysis`,
        "--work-dir",
        paths.workDir,
        "--split",
        "val"
      ]);
      errorReportSummary = buildClassMetricsSummary(evalResult.parsed as EvalMetricsSummary);
    }

    log("analyst+planner: proposing one experiment");
    const catalogueSummary = buildCatalogueSummary(deps.catalogue);
    const { plannerValidation, plannerRawContent } = await deps.runAnalystAndPlannerFn({
      model: deps.model,
      errorReportSummary,
      catalogueSummary,
      catalogue: deps.catalogue,
      historyPath: paths.historyPath
    });

    if (!plannerValidation.ok) {
      log(`planner: rejected (${plannerValidation.reason})`);
      const fields = extractProposalFieldsForHistory(plannerRawContent);
      if (fields !== undefined) {
        recordProposedExperiment(paths.historyPath, { experimentId, ...fields });
        recordExperimentOutcome(paths.historyPath, experimentId, "rejected");
      }
      return {
        result: { experimentId, outcome: "no_proposal", rejectionReason: "no_proposal", valMap5095: null },
        tirionRunsUsed
      };
    }

    proposal = plannerValidation.proposal;
    recordProposedExperiment(paths.historyPath, {
      experimentId,
      catalogueEntryId: proposal.catalogueEntryId,
      settings: proposal.settings,
      targetClusterId: proposal.targetClusterId,
      rationale: proposal.rationale
    });
    log(`planner: proposed "${proposal.catalogueEntryId}" targeting cluster "${proposal.targetClusterId}"`);
  } else {
    log("resuming this experiment's previously recorded, not-yet-resolved proposal");
  }

  const branch = `exp/${experimentId}`;
  const worktreePath = join(paths.worktreesDir, experimentId);
  const champion = readChampionJson(paths.championJsonPath);
  const dataYamlPath = champion.dataYamlPath as string | undefined;
  if (dataYamlPath === undefined) {
    throw new Error("champion.json has no dataYamlPath; run npm run setup-baseline first");
  }

  let usedFallback = false;
  const alreadyTrained = existsSync(lastCheckpointPath(paths.workDir, experimentId));
  let worktreeInfo: { readonly path: string } = { path: worktreePath };
  let localTestsPassed = false;
  let reviewerApproved = false;
  let failureReason: ReportExperimentEntry["rejectionReason"] | undefined;

  if (!alreadyTrained && !isStepDone(paths.experimentStorePath, experimentId, "fixer_accepted")) {
    const MAX_ATTEMPTS = 3;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      log(`fixer: attempt ${attempt}/${MAX_ATTEMPTS}`);
      const useFallback = tirionRunsUsed >= limits.maxTirionRunsPerNight;
      const mode: "tirion" | "fallback" = useFallback ? "fallback" : "tirion";
      worktreeInfo = ensureWorktree(mode, experimentId, branch, worktreePath, paths, deps);

      if (useFallback) {
        usedFallback = true;
        log("fixer: using the no-Tirion fallback (the per-night Tirion cap or a quota condition was hit)");
        try {
          writeFallbackConfig(worktreeInfo.path, proposal);
        } catch {
          // Already written by an earlier attempt before a kill; the settings never change across retries.
        }
      } else {
        let promptResult: TirionPromptRunResult | undefined;
        let outcome: ReturnType<typeof classifyTirionResult> = "failed";
        for (let connectionRetry = 1; connectionRetry <= 3; connectionRetry += 1) {
          if (connectionRetry > 1) {
            const delayMs = backoffDelayMs(connectionRetry - 1);
            log(`fixer: backing off ${delayMs}ms before retrying the lost connection`);
            await deps.sleepFn(delayMs);
          }
          const prompt = buildTirionPrompt(proposal);
          promptResult = deps.runTirionPromptFn({
            tirionBin: deps.tirionBin,
            worktreeDir: worktreeInfo.path,
            prompt,
            timeoutSeconds: deps.tirionTimeoutSeconds,
            maxModelRequests: deps.tirionMaxModelRequests
          });
          outcome = classifyTirionResult(promptResult);
          if (outcome !== "retryable_connection_lost") break;
          log(`fixer: tirion connection lost, retrying within the same attempt (${connectionRetry}/3)`);
        }
        recordAttempt(paths.experimentStorePath, experimentId, `tirion-attempt-${attempt}`);
        tirionRunsUsed += 1;
        log(`fixer: tirion outcome "${outcome}"`);
        if (outcome === "unavailable") {
          usedFallback = true;
          const backoffMs = backoffDelayMs(1);
          log(
            `fixer: tirion reports a quota/usage-limit condition; backing off ${backoffMs}ms, then switching to the no-Tirion fallback`
          );
          await deps.sleepFn(backoffMs);
          try {
            writeFallbackConfig(worktreeInfo.path, proposal);
          } catch {
            // Already written.
          }
        } else if (outcome !== "succeeded") {
          failureReason = "fixer";
          if (attempt < MAX_ATTEMPTS) continue;
          break;
        }
      }

      const commitResult = commitAllWorktreeChanges(
        worktreeInfo.path,
        `experiment ${experimentId}: attempt ${attempt}`,
        deps.gitRunFn ?? ((repoDir, args) => execFileSync(deps.gitBin, [...args], { cwd: repoDir, encoding: "utf8" }))
      );
      if (!commitResult.clean) {
        log("allowlist: the worktree could not be fully committed; treating this attempt as failed");
        failureReason = "fixer";
        if (attempt < MAX_ATTEMPTS) continue;
        break;
      }

      const diffGuard = runDiffGuard(worktreeInfo.path, deps.mainBranch, branch, deps.gitDiffNameOnlyFn);
      if (!diffGuard.ok) {
        log(`allowlist: rejected (touches ${diffGuard.violatingPaths.join(", ")}); no training attempt spent`);
        failureReason = "allowlist";
        if (attempt < MAX_ATTEMPTS) continue;
        break;
      }

      const localTests = deps.runLocalTestsFn(worktreeInfo.path);
      localTestsPassed = localTests.passed;
      log(`local tests: ${localTestsPassed ? "passed" : "failed"}`);

      const gitRunFn =
        deps.gitRunFn ?? ((repoDir: string, args: readonly string[]) => execFileSync(deps.gitBin, [...args], { cwd: repoDir, encoding: "utf8" }));
      const diffText = gitRunFn(worktreeInfo.path, ["diff", "--no-renames", `${deps.mainBranch}...${branch}`]);
      const reviewerResult = await deps.runReviewerFn({
        model: deps.model,
        diff: diffText,
        rationale: proposal.rationale,
        localTestsPassed
      });
      reviewerApproved = reviewerResult.validation.ok && reviewerResult.validation.reply.verdict === "approve";
      log(`reviewer: ${reviewerApproved ? "approve" : "reject"}`);

      if (localTestsPassed && reviewerApproved) {
        failureReason = undefined;
        break;
      }
      failureReason = !localTestsPassed ? "tests" : "reviewer";
      if (attempt < MAX_ATTEMPTS) continue;
    }

    if (failureReason !== undefined) {
      recordExperimentOutcome(paths.historyPath, experimentId, "rejected");
      log(`experiment: rejected (${failureReason})`);
      return {
        result: {
          experimentId,
          outcome: "rejected",
          rejectionReason: failureReason,
          valMap5095: null,
          note: usedFallback ? FALLBACK_NOTE : undefined
        },
        tirionRunsUsed
      };
    }
    markStepDone(paths.experimentStorePath, experimentId, "fixer_accepted");
  } else {
    worktreeInfo = { path: worktreePath };
    localTestsPassed = true;
    reviewerApproved = true;
    log("fixer: already accepted before a prior restart; skipping straight to training");
  }

  log("trainer: training (worktree-sourced; resumes from last.pt automatically if present)");
  const configDict: Record<string, unknown> = { ...proposal.settings };
  if (deps.epochsOverride !== undefined) configDict.epochs = deps.epochsOverride;
  if (deps.experimentTimeLimitMinutes !== undefined) configDict.time_limit_minutes = deps.experimentTimeLimitMinutes;
  const configDir = join(paths.workDir, "experiment-configs");
  mkdirSync(configDir, { recursive: true });
  const configPath = join(configDir, `${experimentId}.json`);
  writeFileSync(configPath, JSON.stringify(configDict, null, 2));

  deps.runPythonModuleFn(deps.pythonBin, worktreeInfo.path, "train.trainer", [
    "--experiment-id",
    experimentId,
    "--data-yaml",
    dataYamlPath,
    "--work-dir",
    paths.workDir,
    "--config",
    configPath
  ]);

  log("evaluator: evaluating this experiment's trained model on val");
  const bestPt = bestCheckpointPath(paths.workDir, experimentId);
  const evalForJudge = deps.runPythonModuleFn(deps.pythonBin, worktreeInfo.path, "eval.evaluate", [
    "--model-path",
    bestPt,
    "--data-yaml",
    dataYamlPath,
    "--run-id",
    `${experimentId}-val`,
    "--work-dir",
    paths.workDir,
    "--split",
    "val"
  ]);
  const challengerScore = asRecord(asRecord(evalForJudge.parsed).overall).map50_95 as number;

  const shiftState = readShiftState(paths.shiftStorePath);
  const judgeDecision = judgeExperiment(challengerScore, shiftState?.nightChampion ?? null, deps.championMarginMap5095);
  log(`judge: ${judgeDecision.won ? "won" : "did not win"} (challenger ${challengerScore}, delta ${judgeDecision.delta})`);

  if (!judgeDecision.won) {
    recordExperimentOutcome(paths.historyPath, experimentId, "rejected");
    return {
      result: {
        experimentId,
        outcome: "rejected",
        rejectionReason: "judge",
        valMap5095: challengerScore,
        note: usedFallback ? FALLBACK_NOTE : undefined
      },
      tirionRunsUsed
    };
  }

  log("git: pushing the branch and opening/reusing this experiment's PR");
  pushBranch(worktreeInfo.path, branch, deps.gitRunFn);
  const pr: PullRequestInfo = openOrReusePullRequest({
    repoDir: worktreeInfo.path,
    branch,
    baseBranch: deps.mainBranch,
    title: `Experiment ${experimentId}: ${proposal.catalogueEntryId}`,
    body: proposal.rationale,
    ghRunFn: deps.ghRunFn
  });
  const commitSha = headCommitSha(worktreeInfo.path, branch, deps.gitRunFn);

  log("sonarqube: waiting for this commit's pull-request quality gate");
  const gate = await waitForPullRequestQualityGate({
    baseUrl: deps.sonarQubeUrl,
    projectKey: deps.sonarQubeProjectKey,
    pullRequestKey: String(pr.number),
    commitSha,
    fetchFn: deps.fetchFn,
    sleepFn: deps.sleepFn
  });
  log(`sonarqube: gate status "${gate.status}"`);

  if (gate.status !== "OK") {
    // "unresolved" (missing/NONE/not-yet-analysed) is never a pass and never costs an attempt: the
    // history entry is left "pending" (recordExperimentOutcome is not called) so the next shift
    // round, or a restart, re-polls the SAME experiment's gate instead of abandoning or re-proposing
    // it. "ERROR" is a genuine, final rejection.
    if (gate.status === "ERROR") {
      recordExperimentOutcome(paths.historyPath, experimentId, "rejected");
    }
    return {
      result: {
        experimentId,
        outcome: gate.status === "unresolved" ? "needs_human" : "rejected",
        rejectionReason: "gate",
        valMap5095: challengerScore,
        prUrl: pr.url,
        note: usedFallback ? FALLBACK_NOTE : undefined
      },
      tirionRunsUsed
    };
  }

  const mergeInputs: MergeDecisionInputs = {
    localTestsPassed,
    reviewerApproved,
    judgeWon: true,
    gateStatus: gate.status,
    autoMerge: deps.autoMerge
  };
  if (!isStepDone(paths.experimentStorePath, experimentId, "merge")) {
    recordAttempt(paths.experimentStorePath, experimentId, "merge");
    const mergeResult = applyMergeDecision(mergeInputs, {
      repoDir: paths.repoDir,
      pullRequestNumber: pr.number,
      mainBranch: deps.mainBranch,
      shiftStorePath: paths.shiftStorePath,
      champion: { experimentId, score: challengerScore, mergedAt: deps.now(), modelPath: bestPt },
      ghRunFn: deps.ghRunFn,
      gitRunFn: deps.gitRunFn
    });
    if (mergeResult.merged) {
      // The night champion (including its model path) is recorded only in the shift's own
      // persisted run state by applyMergeDecision's own recordNightChampion call above -- never in
      // champion.json, which stays the setup-time baseline record `npm run setup-baseline` alone
      // writes (see this module's docstring and docs/PLAN.md's FIX 1). Writing it there too would
      // leave champion.json with an uncommitted, tracked diff after every merge, which is exactly
      // what made a restart's "is the checkout clean" check fail.
      log("git: merged into main; the night champion was updated");
    } else {
      log(`git: left the PR open (${shouldMerge(mergeInputs) ? "merge step reported not merged" : "AUTO_MERGE is false"})`);
    }
    markStepDone(paths.experimentStorePath, experimentId, "merge");
  } else {
    log("git: already merged before a prior restart; not repeating the merge");
  }

  recordExperimentOutcome(paths.historyPath, experimentId, "accepted");
  return {
    result: {
      experimentId,
      outcome: "kept",
      valMap5095: challengerScore,
      prUrl: pr.url,
      note: usedFallback ? FALLBACK_NOTE : undefined
    },
    tirionRunsUsed
  };
}

function resultToReportEntry(result: ExperimentResult, entry: ExperimentHistoryEntry | undefined): ReportExperimentEntry {
  return {
    experimentId: result.experimentId,
    catalogueEntryId: entry?.catalogueEntryId ?? "(no proposal)",
    targetClusterId: entry?.targetClusterId ?? "(none)",
    rationale: entry?.rationale ?? "(the Planner's proposal was rejected before any catalogue entry was recorded)",
    outcome: result.outcome === "no_proposal" ? "rejected" : result.outcome,
    rejectionReason: result.rejectionReason,
    valMap5095: result.valMap5095,
    prUrl: result.prUrl,
    note: result.note
  };
}

/** Runs the Reporter once at the end of the night: the one-per-night test-split evaluation of the
 * final night champion (enforced by `runChampionTestSplitOnce`), compared against `champion.json`'s
 * STORED baseline (never recomputed), then the real Reporter agent call, then both report files
 * written under `paths.reportDir` -- never committed (the user commits `runs/` by hand). */
async function runNightReport(
  shiftStartedAt: string,
  shiftEndedAt: string,
  results: readonly ExperimentResult[],
  paths: ShiftPaths,
  deps: ResolvedDeps
): Promise<void> {
  const champion = readChampionJson(paths.championJsonPath);
  const history = readExperimentHistory(paths.historyPath);
  const entryById = new Map(history.map((entry) => [entry.experimentId, entry]));
  const experiments = results.map((result) => resultToReportEntry(result, entryById.get(result.experimentId)));

  // The night champion -- including its model path -- lives only in the shift's own persisted
  // run state, never champion.json (see this module's docstring and docs/PLAN.md's FIX 1). The
  // seeded "baseline" champion (set by runShift before any experiment runs) is not reported as a
  // champion that "changed hands" tonight: only a real merge sets championExperimentId.
  const nightChampion = readShiftState(paths.shiftStorePath)?.nightChampion ?? null;
  const championExperimentId = nightChampion !== null && nightChampion.experimentId !== "baseline" ? nightChampion.experimentId : null;
  let comparison: ReportData["comparison"] = null;
  if (championExperimentId !== null) {
    const dataYamlPath = champion.dataYamlPath as string | undefined;
    const championModelPath = nightChampion?.modelPath;
    const baselineTestMap5095 = champion.baselineTestMap5095 as number | undefined;
    const baselineTestPerClass = asRecord(champion.baselineTestPerClass) as Readonly<
      Record<string, { readonly map50_95: number | null }>
    >;
    if (dataYamlPath !== undefined && championModelPath !== undefined && baselineTestMap5095 !== undefined) {
      const testEval = runChampionTestSplitOnce(paths.experimentStorePath, () =>
        deps.runPythonModuleFn(deps.pythonBin, paths.repoDir, "eval.evaluate", [
          "--model-path",
          championModelPath,
          "--data-yaml",
          dataYamlPath,
          "--run-id",
          "night-champion-test",
          "--work-dir",
          paths.workDir,
          "--split",
          "test"
        ])
      );
      const overall = asRecord(asRecord(testEval.parsed).overall);
      const championTestPerClass = asRecord(asRecord(testEval.parsed).per_class) as Readonly<
        Record<string, { readonly map50_95: number | null }>
      >;
      comparison = {
        baselineTestMap5095,
        baselineTestPerClass,
        championTestMap5095: overall.map50_95 as number,
        championTestPerClass
      };
    }
  }

  const reportData: ReportData = {
    shiftStartedAt,
    shiftEndedAt,
    shiftDurationMinutes: Math.round((Date.parse(shiftEndedAt) - Date.parse(shiftStartedAt)) / 60000),
    experiments,
    championExperimentId,
    comparison,
    stillMissedImageNames: []
  };

  logStep(paths.logPath, "reporter: writing the night's report", deps.now);
  const reporterResult = await deps.runReporterFn({ model: deps.model, data: reportData });
  const narrative = narrativeToRender(reporterResult.validation);
  mkdirSync(paths.reportDir, { recursive: true });
  writeFileSync(join(paths.reportDir, "report.md"), buildReportMarkdown(reportData, narrative));
  writeFileSync(join(paths.reportDir, "report.html"), buildReportHtml(reportData, narrative));
}

/** Best-effort cleanup of one experiment's worktree after an unexpected error (docs/PLAN.md
 * Milestone 10 bug fix): reads the worktree path this project itself recorded for `experimentId`
 * (see `recordExperimentWorktreePath`), and removes it the way it was created -- `git worktree
 * remove` for a no-Tirion fallback worktree (recognized by living under `paths.worktreesDir`,
 * which only the fallback path ever creates), or `tirion worktree remove` otherwise. Never throws:
 * a cleanup failure here must not itself crash the shift, and nothing to clean up (no recorded
 * path) is not an error either. */
async function cleanupExperimentWorktreeBestEffort(experimentId: string, paths: ShiftPaths, deps: ResolvedDeps): Promise<void> {
  try {
    const recorded = readExperimentWorktree(paths.historyPath, experimentId);
    if (recorded === undefined) return;
    if (recorded.worktreeMode === "fallback") {
      const gitRunFn =
        deps.gitRunFn ?? ((repoDir: string, args: readonly string[]) => execFileSync(deps.gitBin, [...args], { cwd: repoDir, encoding: "utf8" }));
      gitRunFn(paths.repoDir, ["worktree", "remove", recorded.worktreePath, "--force"]);
    } else {
      deps.tirionWorktreeRemoveFn({ tirionBin: deps.tirionBin, repoDir: paths.repoDir, slug: experimentId });
    }
  } catch {
    // Best-effort: swallow every failure here.
  }
}

export interface ShiftSummary {
  readonly shiftStartedAt: string;
  readonly shiftEndedAt: string;
  readonly experimentResults: readonly ExperimentResult[];
}

/** Runs (or resumes) the whole night's shift: logs its start (only on a genuinely fresh shift,
 * never on a restart of one already in progress), starts the 5-minute heartbeat, then loops --
 * proposing and running one experiment at a time -- until `SHIFT_HOURS` has elapsed or
 * `MAX_EXPERIMENTS_PER_NIGHT` is reached (in which case it keeps heartbeating, via the already-
 * running timer, until the shift's own end time, then still runs the Reporter), then logs the end
 * line and stops the heartbeat. */
export async function runShift(paths: ShiftPaths, limits: ShiftLimits, deps: ShiftDeps): Promise<ShiftSummary> {
  const resolved = resolveDeps(deps);
  mkdirSync(paths.worktreesDir, { recursive: true });
  mkdirSync(paths.workDir, { recursive: true });

  const wasFresh = readShiftState(paths.shiftStorePath) === null;
  const shiftState0 = initShiftState(paths.shiftStorePath, resolved.now);
  if (wasFresh) {
    logShiftStarted(paths.logPath, shiftState0.shiftStartedAt, resolved.now);
  } else {
    logStep(paths.logPath, `shift resumed (originally started at ${shiftState0.shiftStartedAt})`, resolved.now);
  }

  // The Judge has nothing to beat until a night champion exists (see steps/judge.ts's own
  // docstring: with no champion yet, judgeExperiment always returns won:false, so the very first
  // experiment of a night could never win). Seed it, once, from champion.json's setup-time
  // baseline (never recomputed -- see baseline/setup-baseline.ts) so the first real challenger is
  // compared against the baseline exactly like every later one is compared against whichever
  // champion currently holds.
  if (readShiftState(paths.shiftStorePath)?.nightChampion === null) {
    const champion = readChampionJson(paths.championJsonPath);
    const baselineValMap5095 = champion.baselineValMap5095 as number | undefined;
    if (baselineValMap5095 !== undefined) {
      recordNightChampion(paths.shiftStorePath, {
        experimentId: "baseline",
        score: baselineValMap5095,
        mergedAt: shiftState0.shiftStartedAt
      });
    }
  }

  const heartbeat = startHeartbeat(paths.logPath, resolved.heartbeatIntervalMs, resolved.now);
  const results: ExperimentResult[] = [];
  try {
    const shiftEndMs = Date.parse(shiftState0.shiftStartedAt) + limits.shiftHours * 60 * 60 * 1000;
    let tirionRunsUsed = countTirionRunsUsed(paths.historyPath);

    while (Date.now() < shiftEndMs) {
      const historyBefore = readExperimentHistory(paths.historyPath);
      const resolvedExperimentCount = historyBefore.filter((entry) => entry.outcome !== "pending").length;
      const { experimentId, resumedProposal } = nextExperimentWork(paths.historyPath);

      if (resumedProposal === undefined && resolvedExperimentCount >= limits.maxExperimentsPerNight) {
        logStep(
          paths.logPath,
          `the experiment cap (${limits.maxExperimentsPerNight}) has been reached; heartbeating until the shift ends`,
          resolved.now
        );
        const remainingMs = shiftEndMs - Date.now();
        if (remainingMs > 0) await resolved.sleepFn(remainingMs);
        break;
      }

      try {
        const { result, tirionRunsUsed: used } = await runOneExperiment(
          experimentId,
          resumedProposal,
          paths,
          limits,
          resolved,
          tirionRunsUsed
        );
        tirionRunsUsed = used;
        results.push(result);
      } catch (error) {
        // Only a STARTUP check may stop the shift (docs/PLAN.md Milestone 10 bug fix): an unexpected
        // exception from anywhere inside one experiment -- a crashed subprocess, a malformed Tirion
        // reply the validators didn't anticipate, a network error polling SonarQube, anything -- is
        // logged, recorded as a loss in the experiment history, its worktree cleaned up best-effort,
        // and the shift moves straight on to the next experiment rather than taking the whole night
        // down with it.
        const message = error instanceof Error ? error.message : String(error);
        logStep(
          paths.logPath,
          `experiment ${experimentId}: unexpected error, recording as lost and continuing: ${message}`,
          resolved.now
        );
        recordExperimentError(paths.historyPath, experimentId, message);
        await cleanupExperimentWorktreeBestEffort(experimentId, paths, resolved);
        results.push({
          experimentId,
          outcome: "rejected",
          rejectionReason: "error",
          valMap5095: null,
          note: `error: ${message}`
        });
      }
      recordRoundCompleted(paths.shiftStorePath);
    }

    const shiftEndedAt = resolved.now();
    await runNightReport(shiftState0.shiftStartedAt, shiftEndedAt, results, paths, resolved);
    logShiftEnded(paths.logPath, shiftState0.shiftStartedAt, shiftEndedAt, resolved.now);
    return { shiftStartedAt: shiftState0.shiftStartedAt, shiftEndedAt, experimentResults: results };
  } finally {
    heartbeat.stop();
  }
}
