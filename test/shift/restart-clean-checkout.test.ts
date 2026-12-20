import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { getGitBin } from "../../src/config/bins.js";
import { checkMainCheckoutClean, runStartupChecks } from "../../src/shift/startup-checks.js";

// Reproduces the real bug this fix addresses, against a REAL git repository (not a fake runFn):
// the shift writes an untracked runs/<night>/shift.log at start, and -- before this fix -- wrote
// nightChampion* fields into the tracked champion.json after every merge. Both used to make
// `git status --porcelain` non-empty, so a restart's "is the main checkout clean" check refused to
// run. checkMainCheckoutClean/runStartupChecks must stay happy through both.

let dir: string;
let gitBin: string;

function git(args: readonly string[]): string {
  return execFileSync(gitBin, [...args], { cwd: dir, encoding: "utf8" });
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-clean-checkout-"));
  gitBin = getGitBin();
  git(["init", "-q"]);
  git(["config", "user.email", "test@example.invalid"]);
  git(["config", "user.name", "Test"]);
  writeFileSync(join(dir, "champion.json"), JSON.stringify({ noise_floor_map50_95: 0.01 }, null, 2) + "\n");
  git(["add", "champion.json"]);
  git(["commit", "-q", "-m", "initial commit"]);
  git(["branch", "-M", "main"]);
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("checkMainCheckoutClean passes against a real repo once an untracked runs/ night folder exists", () => {
  assert.deepEqual(checkMainCheckoutClean(gitBin, dir, "main"), [], "no untracked files yet: still clean");

  // The shift itself writes this, untracked, at start -- see shift/log.ts's logShiftStarted.
  mkdirSync(join(dir, "runs", "2026-12-20"), { recursive: true });
  writeFileSync(join(dir, "runs", "2026-12-20", "shift.log"), "2026-12-20T00:00:00.000Z shift started at ...\n");

  assert.deepEqual(
    checkMainCheckoutClean(gitBin, dir, "main"),
    [],
    "an untracked runs/ folder must never block a restart"
  );
});

test("checkMainCheckoutClean still catches a real, tracked uncommitted change", () => {
  writeFileSync(join(dir, "champion.json"), JSON.stringify({ noise_floor_map50_95: 0.02 }, null, 2) + "\n");
  const problems = checkMainCheckoutClean(gitBin, dir, "main");
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /is not clean/);
});

test("runStartupChecks passes against a real repo with an untracked runs/ folder AND after a merge that leaves champion.json untouched", () => {
  mkdirSync(join(dir, "runs", "2026-12-20"), { recursive: true });
  writeFileSync(join(dir, "runs", "2026-12-20", "shift.log"), "2026-12-20T00:00:00.000Z shift started at ...\n");

  // Simulates what a real merge leaves behind under this fix: champion.json is never written to
  // again after setup, so it stays exactly as committed; only the (untracked) shift state and log
  // reflect the new night champion.
  mkdirSync(join(dir, "worktrees"), { recursive: true });

  const result = runStartupChecks({
    env: { OMEGA_MODEL: "anthropic:claude-opus-5-5", ANTHROPIC_API_KEY: "sk-test" },
    repoDir: dir,
    championJsonPath: join(dir, "champion.json"),
    championMarginMap5095: 0.03,
    visionWorkDir: dir,
    visionDataDir: dir,
    resolveFns: {
      getGitBin: () => gitBin,
      getGhBin: () => gitBin, // any resolvable absolute path; ghAuthRunFn below is faked anyway
      getTirionBin: () => gitBin,
      getVisionPythonBin: () => gitBin
    },
    ghAuthRunFn: () => "Logged in to github.com"
  });

  assert.equal(result.ok, true);
});
