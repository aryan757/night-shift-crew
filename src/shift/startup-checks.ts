/**
 * Startup checks that must fail loudly, before anything in the shift runs (docs/PLAN.md Milestone
 * 10, item 1): every child-process binary resolves to an absolute, executable path; `VISION_PYTHON`
 * resolves the same way; `champion.json` exists and its configured margin exceeds the measured
 * noise floor; `OMEGA_MODEL` is set to a `provider:model` string with the matching provider's API
 * key present in the environment; `gh auth status` succeeds; the main checkout is clean and on
 * `main`; and `VISION_WORK_DIR`/`VISION_DATA_DIR` exist as directories.
 *
 * Every check is a small, independently testable function taking its real dependency as an
 * injectable parameter (a run function, a filesystem predicate, the raw env); `runStartupChecks`
 * composes them and collects every problem rather than stopping at the first one, so a single
 * failed run reports everything wrong at once. `main()` (the `npm run shift`-invoked entry point)
 * calls `runStartupChecks` and exits loudly, printing every problem, before any step of the real
 * workflow runs.
 */

import { existsSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";

import {
  getGhBin,
  getGitBin,
  getTirionBin,
  getVisionPythonBin,
  InvalidBinPathError
} from "../config/bins.js";
import { readChampionJson } from "../checkpoint/champion-json.js";

export class StartupCheckError extends Error {
  constructor(public readonly problems: readonly string[]) {
    super(`Startup checks failed:\n${problems.map((problem) => `- ${problem}`).join("\n")}`);
    this.name = "StartupCheckError";
  }
}

/** Resolves every required binary (git, gh, tirion, the vision Python interpreter) through
 * `config/bins.ts`, which itself enforces "absolute, existing, executable" -- this check's only job
 * is to turn a thrown `InvalidBinPathError` into one problem string per binary, rather than letting
 * the first one crash the whole startup sequence before the others are even checked. */
export function checkBinsResolvable(
  resolveFns: {
    readonly getGitBin?: () => string;
    readonly getGhBin?: () => string;
    readonly getTirionBin?: () => string;
    readonly getVisionPythonBin?: () => string;
  } = {}
): string[] {
  const problems: string[] = [];
  const checks: ReadonlyArray<readonly [string, () => string]> = [
    ["git", resolveFns.getGitBin ?? getGitBin],
    ["gh", resolveFns.getGhBin ?? getGhBin],
    ["tirion", resolveFns.getTirionBin ?? getTirionBin],
    ["VISION_PYTHON", resolveFns.getVisionPythonBin ?? getVisionPythonBin]
  ];
  for (const [label, resolve] of checks) {
    try {
      resolve();
    } catch (error) {
      if (error instanceof InvalidBinPathError) {
        problems.push(`${label}: ${error.message}`);
      } else {
        problems.push(`${label}: ${String(error)}`);
      }
    }
  }
  return problems;
}

/** Provider name (the part of `OMEGA_MODEL` before the first `:`) to the environment variable
 * holding that provider's API key, following Omega's own `provider:model` convention and this
 * project's `.env.example` (ANTHROPIC_API_KEY for `anthropic:...`, OPENAI_API_KEY for
 * `openai:...`). A provider not in this map is itself reported as a problem, rather than silently
 * skipping the key check. */
export const PROVIDER_API_KEY_ENV_NAMES: Readonly<Record<string, string>> = Object.freeze({
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY"
});

/** Checks that `OMEGA_MODEL` is set to a well-formed `provider:model` string (a known provider,
 * from `PROVIDER_API_KEY_ENV_NAMES`, followed by `:` and a non-empty model id) and that the
 * matching provider API key environment variable is set and non-empty. Reads only from `env`
 * (defaulting to `process.env`), never from a `.env` file directly -- whatever loaded `.env` into
 * `process.env` earlier is this project's own concern, not this check's. */
export function checkOmegaModelAndApiKey(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems: string[] = [];
  const omegaModel = env.OMEGA_MODEL;
  if (omegaModel === undefined || omegaModel === "") {
    problems.push("OMEGA_MODEL is not set");
    return problems;
  }
  const separatorIndex = omegaModel.indexOf(":");
  if (separatorIndex <= 0 || separatorIndex === omegaModel.length - 1) {
    problems.push(
      `OMEGA_MODEL "${omegaModel}" is not a well-formed "provider:model" string (e.g. anthropic:claude-opus-5-5)`
    );
    return problems;
  }
  const provider = omegaModel.slice(0, separatorIndex);
  const apiKeyEnvName = PROVIDER_API_KEY_ENV_NAMES[provider];
  if (apiKeyEnvName === undefined) {
    problems.push(
      `OMEGA_MODEL's provider "${provider}" is not one this project knows the API key variable for ` +
        `(known: ${Object.keys(PROVIDER_API_KEY_ENV_NAMES).join(", ")})`
    );
    return problems;
  }
  const apiKey = env[apiKeyEnvName];
  if (apiKey === undefined || apiKey === "") {
    problems.push(`OMEGA_MODEL's provider "${provider}" needs ${apiKeyEnvName} set, but it is not`);
  }
  return problems;
}

/** Checks that `championJsonPath` exists and that `marginMap5095` -- the ONE value the shift
 * actually reads, from `CHAMPION_MARGIN_MAP50_95` in the environment (see `config/env.ts`'s
 * `getChampionMarginMap5095`), never a copy sitting inside `champion.json` -- is strictly greater
 * than `champion.json`'s own measured `noise_floor_map50_95`. This is the same strict-inequality
 * rule `baseline/setup-baseline.ts`'s `ensureNoiseMeasured` enforces at setup time, re-checked here
 * against the live environment value so the two can never silently drift apart. */
export function checkChampionMargin(championJsonPath: string, marginMap5095: number): string[] {
  if (!existsSync(championJsonPath)) {
    return [`champion.json does not exist at ${championJsonPath}; run npm run setup-baseline first`];
  }
  const champion = readChampionJson(championJsonPath);
  const noise = champion.noise_floor_map50_95;
  if (typeof noise !== "number" || !Number.isFinite(noise)) {
    return [`champion.json at ${championJsonPath} has no numeric noise_floor_map50_95`];
  }
  if (!(marginMap5095 > noise)) {
    return [
      `CHAMPION_MARGIN_MAP50_95 (${marginMap5095}) must be greater than champion.json's measured ` +
        `noise_floor_map50_95 (${noise})`
    ];
  }
  return [];
}

export type RunCommandFn = (bin: string, args: readonly string[]) => string;

const defaultRunCommand: RunCommandFn = (bin, args) => execFileSync(bin, [...args], { encoding: "utf8" });

/** Runs `gh auth status` (via the already-resolved, absolute `ghBin`) and reports a problem if it
 * exits non-zero. `runFn` defaults to a real `execFileSync` call; every test injects a fake. */
export function checkGhAuth(ghBin: string, runFn: RunCommandFn = defaultRunCommand): string[] {
  try {
    runFn(ghBin, ["auth", "status"]);
    return [];
  } catch (error) {
    return [`gh auth status failed: ${String(error)}`];
  }
}

/** Checks that the main checkout at `repoDir` is clean (`git status --porcelain` empty) and
 * currently on `mainBranch` (`git rev-parse --abbrev-ref HEAD` equals it exactly). `runFn` defaults
 * to a real `execFileSync` call against the already-resolved, absolute `gitBin`; every test injects
 * a fake. */
export function checkMainCheckoutClean(
  gitBin: string,
  repoDir: string,
  mainBranch: string = "main",
  runFn: (bin: string, args: readonly string[], cwd: string) => string = (bin, args, cwd) =>
    execFileSync(bin, [...args], { cwd, encoding: "utf8" })
): string[] {
  const problems: string[] = [];
  try {
    // --untracked-files=no: the shift itself writes untracked files into the main checkout
    // (runs/<night>/shift.log, and this repo's own runs/ directory in general) before and during
    // every round; those must never block a start or a restart. Only TRACKED changes -- an
    // uncommitted edit to a file git already knows about -- make the checkout "not clean" here.
    const status = runFn(gitBin, ["status", "--porcelain", "--untracked-files=no"], repoDir);
    if (status.trim().length > 0) {
      problems.push(
        `the main checkout at ${repoDir} is not clean (git status --porcelain --untracked-files=no is non-empty)`
      );
    }
  } catch (error) {
    problems.push(`could not read git status for ${repoDir}: ${String(error)}`);
    return problems;
  }
  try {
    const branch = runFn(gitBin, ["rev-parse", "--abbrev-ref", "HEAD"], repoDir).trim();
    if (branch !== mainBranch) {
      problems.push(`the main checkout at ${repoDir} is on branch "${branch}", not "${mainBranch}"`);
    }
  } catch (error) {
    problems.push(`could not read the current branch for ${repoDir}: ${String(error)}`);
  }
  return problems;
}

/** Checks that `path` exists and is a directory. `existsSyncFn`/`statSyncFn` default to the real
 * `node:fs` functions; tests inject fakes so no real directory needs to exist. */
export function checkDirectoryExists(
  envName: string,
  path: string | undefined,
  existsSyncFn: (path: string) => boolean = existsSync,
  statSyncFn: (path: string) => { isDirectory: () => boolean } = statSync
): string[] {
  if (path === undefined || path === "") {
    return [`${envName} is not set`];
  }
  if (!existsSyncFn(path)) {
    return [`${envName}=${path} does not exist`];
  }
  if (!statSyncFn(path).isDirectory()) {
    return [`${envName}=${path} exists but is not a directory`];
  }
  return [];
}

export const CAFFEINATE_REMINDER =
  'Reminder: run the shift under "caffeinate -ims npm run shift" so macOS never sleeps mid-night.';

export interface RunStartupChecksOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly repoDir: string;
  readonly mainBranch?: string;
  readonly championJsonPath: string;
  /** The margin the shift will actually use (read from `CHAMPION_MARGIN_MAP50_95`), checked
   * against `champion.json`'s measured noise floor -- see `checkChampionMargin`. */
  readonly championMarginMap5095: number;
  readonly visionWorkDir: string | undefined;
  readonly visionDataDir: string | undefined;
  readonly ghAuthRunFn?: RunCommandFn;
  readonly gitRunFn?: (bin: string, args: readonly string[], cwd: string) => string;
  readonly resolveFns?: Parameters<typeof checkBinsResolvable>[0];
}

export interface RunStartupChecksResult {
  readonly ok: true;
  readonly caffeinateReminder: string;
}

/** Runs every startup check and throws `StartupCheckError` (naming every problem found, not just
 * the first) if any failed; returns `{ ok: true, caffeinateReminder }` only when every check
 * passes. Binaries are resolved once here and the same resolved `gitBin`/`ghBin` are reused for the
 * `gh auth status` and main-checkout checks, so a a bin-resolution failure is reported once, not
 * duplicated into every check that would otherwise need to resolve it again. */
export function runStartupChecks(options: RunStartupChecksOptions): RunStartupChecksResult {
  const env = options.env ?? process.env;
  const problems: string[] = [...checkBinsResolvable(options.resolveFns)];

  problems.push(...checkOmegaModelAndApiKey(env));
  problems.push(...checkChampionMargin(options.championJsonPath, options.championMarginMap5095));
  problems.push(...checkDirectoryExists("VISION_WORK_DIR", options.visionWorkDir));
  problems.push(...checkDirectoryExists("VISION_DATA_DIR", options.visionDataDir));

  // gh auth status and the main-checkout check both need an already-resolved bin path; if bins
  // failed to resolve above, skip these two rather than let them throw a second, less specific
  // InvalidBinPathError on top of the one already reported.
  const binsResolved = checkBinsResolvable(options.resolveFns).length === 0;
  if (binsResolved) {
    const ghBin = (options.resolveFns?.getGhBin ?? getGhBin)();
    const gitBin = (options.resolveFns?.getGitBin ?? getGitBin)();
    problems.push(...checkGhAuth(ghBin, options.ghAuthRunFn));
    problems.push(...checkMainCheckoutClean(gitBin, options.repoDir, options.mainBranch, options.gitRunFn));
  }

  if (problems.length > 0) {
    throw new StartupCheckError(problems);
  }

  return { ok: true, caffeinateReminder: CAFFEINATE_REMINDER };
}
