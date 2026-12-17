import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import {
  MissingEnvError,
  getAutoMerge,
  getEnv,
  getGhRepo,
  getGithubToken,
  getMaxIssueAttempts,
  getMaxIssuesPerNight,
  getMaxTirionRunsPerNight,
  getOmegaModel,
  getRunStorePath,
  getShiftHours,
  getSonarQubeOrg,
  getSonarQubeProjectKey,
  getSonarQubeToken,
  getSonarQubeUrl,
  getTargetRepoBaseBranch,
  getTargetRepoPath,
  getTargetRepoUrl,
  getTirionBuildBaseModel,
  requireEnv
} from "../../src/config/env.js";

const TRACKED_VARS = [
  "OMEGA_MODEL",
  "TIRION_BUILD_BASE_MODEL",
  "SONARQUBE_URL",
  "SONARQUBE_TOKEN",
  "SONARQUBE_ORG",
  "SONARQUBE_PROJECT_KEY",
  "TARGET_REPO_PATH",
  "TARGET_REPO_URL",
  "TARGET_REPO_BASE_BRANCH",
  "GITHUB_TOKEN",
  "GH_REPO",
  "SHIFT_HOURS",
  "MAX_ISSUES_PER_NIGHT",
  "MAX_TIRION_RUNS_PER_NIGHT",
  "MAX_ISSUE_ATTEMPTS",
  "AUTO_MERGE",
  "RUN_STORE_PATH"
];

let saved: Record<string, string | undefined>;

beforeEach(() => {
  saved = Object.fromEntries(TRACKED_VARS.map((name) => [name, process.env[name]]));
  for (const name of TRACKED_VARS) delete process.env[name];
});

afterEach(() => {
  for (const name of TRACKED_VARS) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

test("every variable Milestone 1's smoke tests touch has a usable default or is read lazily", () => {
  // No env vars set: defaults apply, and nothing required by a scout/model/git
  // integration is read just by importing this module.
  assert.equal(getShiftHours(), 6.5);
  assert.equal(getMaxIssueAttempts(), 3);
  assert.equal(getAutoMerge(), false);
  assert.equal(getRunStorePath(), "./runs");
  assert.equal(getSonarQubeUrl(), "https://sonarcloud.io");
  assert.equal(getMaxIssuesPerNight(), undefined);
  assert.equal(getMaxTirionRunsPerNight(), undefined);
});

test("requireEnv throws MissingEnvError, not a generic error, when a variable is unset", () => {
  assert.throws(() => requireEnv("OMEGA_MODEL"), MissingEnvError);
});

test("requireEnv returns the value once set", () => {
  process.env.OMEGA_MODEL = "anthropic:claude-opus-5-5";
  assert.equal(requireEnv("OMEGA_MODEL"), "anthropic:claude-opus-5-5");
});

test("getEnv falls back to its default, or undefined with none, when unset", () => {
  assert.equal(getEnv("SOME_UNSET_VAR"), undefined);
  assert.equal(getEnv("SOME_UNSET_VAR", "fallback"), "fallback");
  process.env.SOME_UNSET_VAR = "";
  assert.equal(getEnv("SOME_UNSET_VAR", "fallback"), "fallback");
  delete process.env.SOME_UNSET_VAR;
});

test("every required getter throws MissingEnvError when unset and returns the value once set", () => {
  assert.throws(() => getOmegaModel(), MissingEnvError);
  assert.throws(() => getSonarQubeToken(), MissingEnvError);
  assert.throws(() => getSonarQubeProjectKey(), MissingEnvError);
  assert.throws(() => getGithubToken(), MissingEnvError);
  assert.throws(() => getGhRepo(), MissingEnvError);

  process.env.OMEGA_MODEL = "anthropic:claude-opus-5-5";
  process.env.SONARQUBE_TOKEN = "token";
  process.env.SONARQUBE_PROJECT_KEY = "proj";
  process.env.GITHUB_TOKEN = "ghp_x";
  process.env.GH_REPO = "owner/repo";
  assert.equal(getOmegaModel(), "anthropic:claude-opus-5-5");
  assert.equal(getSonarQubeToken(), "token");
  assert.equal(getSonarQubeProjectKey(), "proj");
  assert.equal(getGithubToken(), "ghp_x");
  assert.equal(getGhRepo(), "owner/repo");
});

test("optional getters default to undefined and pick up a set value", () => {
  assert.equal(getTirionBuildBaseModel(), undefined);
  assert.equal(getSonarQubeOrg(), undefined);
  assert.equal(getTargetRepoPath(), undefined);
  assert.equal(getTargetRepoUrl(), undefined);
  assert.equal(getTargetRepoBaseBranch(), "main");

  process.env.TIRION_BUILD_BASE_MODEL = "anthropic:claude-opus-5-5";
  process.env.SONARQUBE_ORG = "my-org";
  process.env.TARGET_REPO_PATH = "/tmp/target";
  process.env.TARGET_REPO_URL = "https://example.com/repo.git";
  process.env.TARGET_REPO_BASE_BRANCH = "develop";
  assert.equal(getTirionBuildBaseModel(), "anthropic:claude-opus-5-5");
  assert.equal(getSonarQubeOrg(), "my-org");
  assert.equal(getTargetRepoPath(), "/tmp/target");
  assert.equal(getTargetRepoUrl(), "https://example.com/repo.git");
  assert.equal(getTargetRepoBaseBranch(), "develop");

  delete process.env.TIRION_BUILD_BASE_MODEL;
  delete process.env.SONARQUBE_ORG;
  delete process.env.TARGET_REPO_PATH;
  delete process.env.TARGET_REPO_URL;
  delete process.env.TARGET_REPO_BASE_BRANCH;
});

test("numeric and boolean parsing rejects bad input with a clear error", () => {
  process.env.SHIFT_HOURS = "not-a-number";
  assert.throws(() => getShiftHours(), /SHIFT_HOURS/);

  process.env.SHIFT_HOURS = "0";
  assert.throws(() => getShiftHours(), /SHIFT_HOURS/);

  process.env.AUTO_MERGE = "yes";
  assert.throws(() => getAutoMerge(), /AUTO_MERGE/);

  process.env.AUTO_MERGE = "true";
  assert.equal(getAutoMerge(), true);

  process.env.MAX_ISSUE_ATTEMPTS = "-1";
  assert.throws(() => getMaxIssueAttempts(), /MAX_ISSUE_ATTEMPTS/);

  process.env.MAX_ISSUES_PER_NIGHT = "not-a-number";
  assert.throws(() => getMaxIssuesPerNight(), /MAX_ISSUES_PER_NIGHT/);
  process.env.MAX_ISSUES_PER_NIGHT = "5";
  assert.equal(getMaxIssuesPerNight(), 5);

  process.env.MAX_TIRION_RUNS_PER_NIGHT = "not-a-number";
  assert.throws(() => getMaxTirionRunsPerNight(), /MAX_TIRION_RUNS_PER_NIGHT/);
  process.env.MAX_TIRION_RUNS_PER_NIGHT = "10";
  assert.equal(getMaxTirionRunsPerNight(), 10);

  process.env.RUN_STORE_PATH = "/tmp/custom-runs";
  assert.equal(getRunStorePath(), "/tmp/custom-runs");

  process.env.SONARQUBE_URL = "https://sonar.example.com";
  assert.equal(getSonarQubeUrl(), "https://sonar.example.com");
});
