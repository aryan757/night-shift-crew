/**
 * All configuration for Night Shift Crew comes from environment variables,
 * read lazily: a command that never needs SonarQube or a model never fails
 * for lacking one. Each getter below is called only from the code path that
 * actually needs the value, so Milestone 1's smoke tests can run with zero
 * environment variables set.
 */

export class MissingEnvError extends Error {
  constructor(public readonly name: string) {
    super(`Missing required environment variable: ${name}`);
    this.name = "MissingEnvError";
  }
}

/** Reads an environment variable, treating "" the same as unset. */
function readRaw(name: string): string | undefined {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
}

/** Reads an optional string variable, with an optional default. */
export function getEnv(name: string, fallback?: string): string | undefined {
  return readRaw(name) ?? fallback;
}

/** Reads a required string variable, throwing MissingEnvError when absent. */
export function requireEnv(name: string): string {
  const value = readRaw(name);
  if (value === undefined) throw new MissingEnvError(name);
  return value;
}

function parsePositiveNumber(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`Environment variable ${name} must be a positive number, got: ${raw}`);
  }
  return value;
}

function parseNonNegativeInt(name: string, raw: string): number {
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`Environment variable ${name} must be a non-negative integer, got: ${raw}`);
  }
  return value;
}

function parseBoolean(name: string, raw: string): boolean {
  const normalized = raw.trim().toLowerCase();
  if (normalized === "true" || normalized === "1") return true;
  if (normalized === "false" || normalized === "0") return false;
  throw new Error(`Environment variable ${name} must be "true" or "false", got: ${raw}`);
}

/** Model id for the planner/reviewer/reporter agents, e.g. "anthropic:claude-opus-5-5". */
export function getOmegaModel(): string {
  return requireEnv("OMEGA_MODEL");
}

/** Optional override passed through to `tirion --prompt --build-base-model`. */
export function getTirionBuildBaseModel(): string | undefined {
  return getEnv("TIRION_BUILD_BASE_MODEL");
}

export function getSonarQubeUrl(): string {
  return getEnv("SONARQUBE_URL", "https://sonarcloud.io")!;
}

export function getSonarQubeToken(): string {
  return requireEnv("SONARQUBE_TOKEN");
}

export function getSonarQubeOrg(): string | undefined {
  return getEnv("SONARQUBE_ORG");
}

export function getSonarQubeProjectKey(): string {
  return requireEnv("SONARQUBE_PROJECT_KEY");
}

/** Local path to the target repo checkout. Required unless TARGET_REPO_URL is set. */
export function getTargetRepoPath(): string | undefined {
  return getEnv("TARGET_REPO_PATH");
}

export function getTargetRepoUrl(): string | undefined {
  return getEnv("TARGET_REPO_URL");
}

export function getTargetRepoBaseBranch(): string {
  return getEnv("TARGET_REPO_BASE_BRANCH", "main")!;
}

export function getGithubToken(): string {
  return requireEnv("GITHUB_TOKEN");
}

/** "owner/repo" for the target repository's pull requests. */
export function getGhRepo(): string {
  return requireEnv("GH_REPO");
}

/** Hours a single shift runs before stopping. Default 6.5. */
export function getShiftHours(): number {
  const raw = getEnv("SHIFT_HOURS", "6.5")!;
  return parsePositiveNumber("SHIFT_HOURS", raw);
}

/** Cap on issues started in one shift. Undefined means unlimited. */
export function getMaxIssuesPerNight(): number | undefined {
  const raw = getEnv("MAX_ISSUES_PER_NIGHT");
  return raw === undefined ? undefined : parseNonNegativeInt("MAX_ISSUES_PER_NIGHT", raw);
}

/** Cap on `tirion --prompt` invocations in one shift. Undefined means unlimited. */
export function getMaxTirionRunsPerNight(): number | undefined {
  const raw = getEnv("MAX_TIRION_RUNS_PER_NIGHT");
  return raw === undefined ? undefined : parseNonNegativeInt("MAX_TIRION_RUNS_PER_NIGHT", raw);
}

/** Attempts allowed per issue before it is marked "needs human". Default 3. */
export function getMaxIssueAttempts(): number {
  const raw = getEnv("MAX_ISSUE_ATTEMPTS", "3")!;
  return parseNonNegativeInt("MAX_ISSUE_ATTEMPTS", raw);
}

/** Whether a passing issue's PR merges automatically. Default false. */
export function getAutoMerge(): boolean {
  const raw = getEnv("AUTO_MERGE", "false")!;
  return parseBoolean("AUTO_MERGE", raw);
}

/** Directory holding shift/issue checkpoints and the run log. Default ./runs */
export function getRunStorePath(): string {
  return getEnv("RUN_STORE_PATH", "./runs")!;
}

/** Cap on experiments started in one shift, per docs/PLAN.md's Milestone 10 env var (distinct from
 * the Milestone-1-era `MAX_ISSUES_PER_NIGHT`). Undefined means the caller should apply its own
 * default (the shift orchestrator uses 20). */
export function getMaxExperimentsPerNight(): number | undefined {
  const raw = getEnv("MAX_EXPERIMENTS_PER_NIGHT");
  return raw === undefined ? undefined : parseNonNegativeInt("MAX_EXPERIMENTS_PER_NIGHT", raw);
}

/** The vision/ data directory (`VISION_DATA_DIR`), required before any data-prep or baseline step
 * runs. */
export function getVisionDataDir(): string {
  return requireEnv("VISION_DATA_DIR");
}

/** The vision/ work directory (`VISION_WORK_DIR`, git-ignored): where training/eval artifacts,
 * weights and checkpoints live. Required before any training/eval step runs. */
export function getVisionWorkDir(): string {
  return requireEnv("VISION_WORK_DIR");
}

/** The margin (in val mAP50-95) a challenger must beat the current champion by, read from
 * `CHAMPION_MARGIN_MAP50_95`. A startup check (see `shift/startup-checks.ts`) asserts this exceeds
 * the measured noise floor stored in `champion.json`. */
export function getChampionMarginMap5095(): number {
  return parsePositiveNumber("CHAMPION_MARGIN_MAP50_95", requireEnv("CHAMPION_MARGIN_MAP50_95"));
}

/** This project's own checkout root, defaulting to the current working directory -- every CLI entry
 * point in this project is invoked from the repo root, so this only needs overriding in a test. */
export function getRepoDir(): string {
  return getEnv("NSV_REPO_DIR", process.cwd())!;
}

/** Path to the committed `champion.json`, defaulting to `<repoDir>/champion.json` (see
 * `baseline/setup-baseline-cli.ts`'s matching default). */
export function getChampionJsonPath(): string {
  return getEnv("NSV_CHAMPION_JSON_PATH", `${getRepoDir()}/champion.json`)!;
}

/** Per-experiment wall-clock training time limit in minutes, read from
 * `EXPERIMENT_TIME_LIMIT_MINUTES`. Undefined means the caller should apply its own default (the
 * Python trainer's own `ExperimentConfig.time_limit_minutes` default). */
export function getExperimentTimeLimitMinutes(): number | undefined {
  const raw = getEnv("EXPERIMENT_TIME_LIMIT_MINUTES");
  return raw === undefined ? undefined : parsePositiveNumber("EXPERIMENT_TIME_LIMIT_MINUTES", raw);
}

/** Rehearsal-mode override for the Python trainer's epoch count (`EPOCHS_OVERRIDE`), e.g. "1" for a
 * short real run before the night (docs/PLAN.md Milestone 10, item 5). Undefined means no override:
 * each experiment's own catalogue-chosen (or default) epoch count is used unchanged. */
export function getEpochsOverride(): number | undefined {
  const raw = getEnv("EPOCHS_OVERRIDE");
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment variable EPOCHS_OVERRIDE must be a positive integer, got: ${raw}`);
  }
  return value;
}
