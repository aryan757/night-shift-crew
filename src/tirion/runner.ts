/**
 * Drives the real `tirion` CLI as the Fixer: creates a worktree for one experiment, runs a
 * headless `--prompt` inside it with only the validated Planner proposal and the allow-list rules,
 * classifies the result (including Tirion's documented exit codes and a quota/usage-limit message
 * as "unavailable"), and removes the worktree once the experiment ends.
 *
 * Every function here takes `tirionBin` explicitly (the path to the `tirion` executable) and shells
 * out to it with `spawnSync`, never a mocked function -- so a test points `tirionBin` at a small
 * fake script (exit codes 0/1/75/130, an out-of-allow-list diff, a quota message) and gets the real
 * subprocess/exit-code/stdout-parsing behavior, while never calling the real `tirion` or a real LLM.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { PlannerProposal } from "../agents/planner.js";
import { ALLOWED_PATH_PREFIXES } from "../allowlist/diff-guard.js";

export interface TirionWorktreeAddOptions {
  readonly tirionBin: string;
  readonly repoDir: string;
  readonly slug: string;
  readonly fromRef: string;
  readonly branch: string;
}

export interface TirionWorktreeInfo {
  readonly slug: string;
  readonly branch: string;
  readonly path: string;
}

export class TirionCliError extends Error {
  constructor(
    message: string,
    public readonly exitCode: number | null,
    public readonly stdout: string,
    public readonly stderr: string
  ) {
    super(message);
    this.name = "TirionCliError";
  }
}

/** Finds the first object in `value` (searched recursively, breadth-first, depth-bounded) that has
 * `slug === targetSlug`. `tirion worktree add --json`'s exact success shape was not fully
 * confirmable in this environment (worktree creation writes outside the sandbox), so this searches
 * for the entry by slug rather than assuming one fixed path through the JSON, while still failing
 * loudly (returning `undefined`) if no matching entry exists at all. */
export function findWorktreeEntry(value: unknown, targetSlug: string, depth = 0): TirionWorktreeInfo | undefined {
  if (depth > 6 || typeof value !== "object" || value === null) return undefined;
  if (!Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    if (record.slug === targetSlug && typeof record.branch === "string" && typeof record.path === "string") {
      return { slug: targetSlug, branch: record.branch, path: record.path };
    }
  }
  const children: unknown[] = Array.isArray(value) ? value : Object.values(value as Record<string, unknown>);
  for (const child of children) {
    const found = findWorktreeEntry(child, targetSlug, depth + 1);
    if (found) return found;
  }
  return undefined;
}

/** Runs `tirion worktree add <slug> --from <fromRef> --branch <branch> --json` and returns the new
 * worktree's path. Throws `TirionCliError` on a non-zero exit or a reply with no matching slug. */
export function tirionWorktreeAdd(options: TirionWorktreeAddOptions): TirionWorktreeInfo {
  const result = spawnSync(
    options.tirionBin,
    ["worktree", "add", options.slug, "--from", options.fromRef, "--branch", options.branch, "--json"],
    { cwd: options.repoDir, encoding: "utf8" }
  );
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (result.status !== 0) {
    throw new TirionCliError(
      `tirion worktree add ${options.slug} failed (exit ${result.status})`,
      result.status,
      stdout,
      stderr
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(stdout);
  } catch (error) {
    throw new TirionCliError(
      `tirion worktree add ${options.slug} printed non-JSON output: ${String(error)}`,
      result.status,
      stdout,
      stderr
    );
  }
  const entry = findWorktreeEntry(parsed, options.slug);
  if (entry === undefined) {
    throw new TirionCliError(
      `tirion worktree add ${options.slug} succeeded but its JSON names no worktree for that slug`,
      result.status,
      stdout,
      stderr
    );
  }
  return entry;
}

export interface TirionWorktreeListOptions {
  readonly tirionBin: string;
  readonly repoDir: string;
}

/** Runs `tirion worktree list --json` and returns the raw parsed JSON (the same shape
 * `tirionWorktreeAdd` searches with `findWorktreeEntry`), or throws `TirionCliError` on a non-zero
 * exit or unparseable output. Used to find an experiment's own worktree by slug when this
 * project's own record of its path is missing or stale (docs/PLAN.md Milestone 10 bug fix) --
 * `tirion worktree add` creates worktrees under its own fixed location
 * (`~/Tirion/Worktrees/<repo>/<slug>`), never wherever this project might otherwise guess, so a
 * plain `fs.existsSync` on a guessed path can never find one that genuinely exists. */
export function tirionWorktreeList(options: TirionWorktreeListOptions): unknown {
  const result = spawnSync(options.tirionBin, ["worktree", "list", "--json"], {
    cwd: options.repoDir,
    encoding: "utf8"
  });
  const stdout = result.stdout ?? "";
  const stderr = result.stderr ?? "";
  if (result.status !== 0) {
    throw new TirionCliError(`tirion worktree list failed (exit ${result.status})`, result.status, stdout, stderr);
  }
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new TirionCliError(`tirion worktree list printed non-JSON output: ${String(error)}`, result.status, stdout, stderr);
  }
}

export interface TirionWorktreeRemoveOptions {
  readonly tirionBin: string;
  readonly repoDir: string;
  readonly slug: string;
}

/** Runs `tirion worktree remove <slug> --json`. Best-effort: a removal failure (uncommitted
 * changes, a branch no other ref holds -- `tirion worktree remove --help`'s own documented
 * refusals) is returned, not thrown, so a kill-and-restart night does not crash over cleanup; the
 * caller decides what to do with a failed removal (log it and move on, or retry on a later round). */
export function tirionWorktreeRemove(options: TirionWorktreeRemoveOptions): {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
} {
  const result = spawnSync(options.tirionBin, ["worktree", "remove", options.slug, "--json"], {
    cwd: options.repoDir,
    encoding: "utf8"
  });
  return { ok: result.status === 0, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
}

/** The prompt handed to Tirion: only the validated Planner proposal and the allow-list rules --
 * never the raw Analyst/Planner conversation, the catalogue's full text, or anything else, so the
 * prompt itself cannot smuggle in an instruction to touch a disallowed path. */
export function buildTirionPrompt(proposal: PlannerProposal): string {
  const allowList = ALLOWED_PATH_PREFIXES.map((prefix) => `${prefix}/**`).join(", ");
  return [
    "You are implementing one experiment in a Python YOLO training project.",
    "",
    `Experiment id: ${proposal.experimentId}`,
    `Catalogue entry: ${proposal.catalogueEntryId}`,
    `Settings to apply: ${JSON.stringify(proposal.settings)}`,
    `Target failure cluster: ${proposal.targetClusterId}`,
    `Rationale: ${proposal.rationale}`,
    "",
    `You may change ONLY files under: ${allowList}. Do not touch any other path, including tests,`,
    "data, evaluation/metric code, or project configuration outside configs/experiments/. Make the",
    "smallest change that applies the settings above. Commit your change when done."
  ].join("\n");
}

export interface RunTirionPromptOptions {
  readonly tirionBin: string;
  readonly worktreeDir: string;
  readonly prompt: string;
  readonly timeoutSeconds: number;
  readonly maxModelRequests: number;
  readonly buildBaseModel?: string;
}

export interface TirionPromptRunResult {
  readonly exitCode: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: string;
  readonly stderr: string;
}

/** Writes `options.prompt` to a temp file and runs
 * `tirion -C <worktreeDir> --prompt @<file> --format result-json --prompt-permission-mode
 * fail-on-ask --timeout <seconds> --max-model-requests <N>` inside it. Returns the raw result;
 * see `classifyTirionResult` for turning it into an outcome the shift runner acts on. */
export function runTirionPrompt(options: RunTirionPromptOptions): TirionPromptRunResult {
  const promptDir = mkdtempSync(join(tmpdir(), "nsv-tirion-prompt-"));
  const promptPath = join(promptDir, "prompt.txt");
  const tmpPromptPath = `${promptPath}.tmp`;
  writeFileSync(tmpPromptPath, options.prompt, "utf8");
  renameSync(tmpPromptPath, promptPath);

  const args = [
    "-C",
    options.worktreeDir,
    "--prompt",
    `@${promptPath}`,
    "--format",
    "result-json",
    "--prompt-permission-mode",
    "fail-on-ask",
    "--timeout",
    String(options.timeoutSeconds),
    "--max-model-requests",
    String(options.maxModelRequests)
  ];
  if (options.buildBaseModel !== undefined) {
    args.push("--build-base-model", options.buildBaseModel);
  }

  const result = spawnSync(options.tirionBin, args, { encoding: "utf8" });
  return {
    exitCode: result.status,
    signal: result.signal,
    stdout: result.stdout ?? "",
    stderr: result.stderr ?? ""
  };
}

export type TirionOutcome =
  | "succeeded"
  | "failed"
  | "retryable_connection_lost"
  | "unavailable"
  | "timed_out"
  | "interrupted";

/** Text fragments that mark Tirion as reporting a usage-limit or quota condition rather than a
 * genuine failure of the attempt; matched case-insensitively against stdout and stderr together. */
const UNAVAILABLE_MESSAGE_FRAGMENTS = ["usage limit", "quota", "rate limit", "rate-limited"];

function mentionsUnavailability(stdout: string, stderr: string): boolean {
  const combined = `${stdout}\n${stderr}`.toLowerCase();
  return UNAVAILABLE_MESSAGE_FRAGMENTS.some((fragment) => combined.includes(fragment));
}

/** Classifies a `runTirionPrompt` result into one outcome, per Tirion's documented exit codes
 * (`tirion --help`'s "Exit codes" section): 0 succeeded; 75 connection lost, safe to retry within
 * the same attempt; 130/143 a signal or the run's own `--timeout` firing; a usage-limit or quota
 * message anywhere in stdout/stderr is "unavailable" regardless of exit code, since that condition
 * means back off and try again later, not that this attempt itself was wrong; anything else
 * (1 failed, 2 usage error, 3 not found, or an unrecognized code) is "failed". */
export function classifyTirionResult(result: TirionPromptRunResult): TirionOutcome {
  if (mentionsUnavailability(result.stdout, result.stderr)) return "unavailable";
  if (result.exitCode === 0) return "succeeded";
  if (result.exitCode === 75) return "retryable_connection_lost";
  if (result.exitCode === 130) return "interrupted";
  if (result.exitCode === 143) return "timed_out";
  return "failed";
}
