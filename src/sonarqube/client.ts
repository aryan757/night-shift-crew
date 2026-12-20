/**
 * Reads SonarCloud's public Web API for one pull request's quality gate (docs/PLAN.md Milestone 8).
 * This project is public, so these reads need no token: confirmed directly against the real
 * endpoints (`api/project_pull_requests/list` and `api/qualitygates/project_status`) for
 * `aryan757_night-shift-crew`, both answering with no Authorization header.
 *
 * Every function takes an injectable `fetchFn` (defaulting to the global `fetch`), so tests run
 * against a fake HTTP server, never the real SonarCloud.
 */

export type FetchFn = (url: string) => Promise<{ readonly status: number; readonly json: () => Promise<unknown> }>;

export interface SonarQubeClientOptions {
  readonly baseUrl: string;
  readonly projectKey: string;
  readonly fetchFn?: FetchFn;
}

export interface PullRequestAnalysis {
  readonly key: string;
  readonly commitSha: string | undefined;
  readonly analysisDate: string | undefined;
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/** Finds `api/project_pull_requests/list`'s entry for `pullRequestKey`, or `undefined` if there is
 * none yet (the PR has not been scanned, or does not exist as far as SonarQube knows). The exact
 * field names (`key`, `commit.sha`, `analysisDate`) were confirmed against the real endpoint's
 * response shape for this project; a missing or differently-shaped `commit` is tolerated (its sha
 * comes back `undefined`), since `waitForPullRequestAnalysis` treats that the same as "not yet
 * analysed", never as a pass. */
export async function listPullRequestAnalyses(
  options: SonarQubeClientOptions
): Promise<readonly PullRequestAnalysis[]> {
  const fetchFn = options.fetchFn ?? ((url: string) => fetch(url));
  const url = `${options.baseUrl}/api/project_pull_requests/list?project=${encodeURIComponent(options.projectKey)}`;
  const response = await fetchFn(url);
  if (response.status !== 200) return [];
  const body = (await response.json()) as { pullRequests?: unknown };
  const pullRequests = Array.isArray(body.pullRequests) ? body.pullRequests : [];
  return pullRequests
    .filter((entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null)
    .map((entry) => ({
      key: textOf(entry.key) ?? "",
      commitSha: textOf((entry.commit as Record<string, unknown> | undefined)?.sha),
      analysisDate: textOf(entry.analysisDate)
    }));
}

export type QualityGateStatus = "OK" | "ERROR" | "unresolved";

export interface QualityGateResult {
  readonly status: QualityGateStatus;
  /** The raw `projectStatus.status` SonarQube returned, when there was one (absent for a 404 "not
   * found" response, which is also reported as `status: "unresolved"`). */
  readonly rawStatus: string | undefined;
}

/** Calls `api/qualitygates/project_status?projectKey=...&pullRequest=...` for one PR. `OK` maps to
 * `"OK"`, `ERROR` maps to `"ERROR"`; a 404 (the PR has no analysis yet, SonarQube's documented
 * response for an unanalysed or unknown pull request -- confirmed directly against the real
 * endpoint), a missing `projectStatus.status`, or any other status string is `"unresolved"` --
 * never a pass, by docs/PLAN.md's own rule. */
export async function getQualityGateStatus(
  options: SonarQubeClientOptions & { readonly pullRequestKey: string }
): Promise<QualityGateResult> {
  const fetchFn = options.fetchFn ?? ((url: string) => fetch(url));
  const url =
    `${options.baseUrl}/api/qualitygates/project_status` +
    `?projectKey=${encodeURIComponent(options.projectKey)}&pullRequest=${encodeURIComponent(options.pullRequestKey)}`;
  const response = await fetchFn(url);
  if (response.status !== 200) {
    return { status: "unresolved", rawStatus: undefined };
  }
  const body = (await response.json()) as { projectStatus?: { status?: unknown } };
  const rawStatus = textOf(body.projectStatus?.status);
  if (rawStatus === "OK") return { status: "OK", rawStatus };
  if (rawStatus === "ERROR") return { status: "ERROR", rawStatus };
  return { status: "unresolved", rawStatus };
}

export interface WaitForAnalysisOptions extends SonarQubeClientOptions {
  readonly pullRequestKey: string;
  readonly commitSha: string;
  readonly pollIntervalMs?: number;
  readonly maxAttempts?: number;
  /** Injectable sleep, defaulting to a real `setTimeout`-based wait; tests pass a no-op so a
   * multi-attempt poll runs instantly. */
  readonly sleepFn?: (ms: number) => Promise<void>;
}

export interface WaitForAnalysisResult {
  readonly analysed: boolean;
  readonly attempts: number;
}

const defaultSleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Polls `listPullRequestAnalyses` until it finds an entry for `pullRequestKey` whose `commitSha`
 * matches `commitSha` exactly -- the scan of a PR's PREVIOUS commit must never be read as covering
 * its newest one. Backs off with a fixed interval between attempts (no exponential growth needed
 * here: SonarCloud's own scan latency is the bottleneck, not a rate limit); gives up after
 * `maxAttempts` (default 20) and reports `analysed: false` rather than throwing, so a caller can
 * treat a timeout as "unresolved" the same way a missing quality-gate result is. */
export async function waitForPullRequestAnalysis(
  options: WaitForAnalysisOptions
): Promise<WaitForAnalysisResult> {
  const maxAttempts = options.maxAttempts ?? 20;
  const pollIntervalMs = options.pollIntervalMs ?? 15_000;
  const sleep = options.sleepFn ?? defaultSleep;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const analyses = await listPullRequestAnalyses(options);
    const match = analyses.find(
      (entry) => entry.key === options.pullRequestKey && entry.commitSha === options.commitSha
    );
    if (match !== undefined) {
      return { analysed: true, attempts: attempt };
    }
    if (attempt < maxAttempts) {
      await sleep(pollIntervalMs);
    }
  }
  return { analysed: false, attempts: maxAttempts };
}

export interface PullRequestQualityGateOptions extends SonarQubeClientOptions {
  readonly pullRequestKey: string;
  readonly commitSha: string;
  readonly pollIntervalMs?: number;
  readonly maxAttempts?: number;
  readonly sleepFn?: (ms: number) => Promise<void>;
}

/** The full Milestone-8 sequence for one PR: wait for SonarCloud to have analysed its exact newest
 * commit (never an older one), then read that PR's own quality gate status -- never the project's
 * (main-branch) status, which this module never even requests. A commit that never gets analysed
 * within `maxAttempts` is reported `"unresolved"`, exactly as a missing or `NONE` gate result is. */
export async function waitForPullRequestQualityGate(
  options: PullRequestQualityGateOptions
): Promise<QualityGateResult> {
  const waited = await waitForPullRequestAnalysis(options);
  if (!waited.analysed) {
    return { status: "unresolved", rawStatus: undefined };
  }
  return getQualityGateStatus(options);
}
