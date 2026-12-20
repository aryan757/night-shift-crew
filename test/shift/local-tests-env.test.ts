import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { defaultRunLocalTests, minimalTestEnv } from "../../src/shift/orchestrator.js";

const FAKE_PYTHON_ENV_CHECK_PATH = fileURLToPath(new URL("../fixtures/fake-python-env-check.sh", import.meta.url));

// Regression (docs/PLAN.md Milestone 10 bug fix, real rehearsal runs/rehearsal-1): local tests used
// to run with the shift's full environment, including OMEGA_MODEL's API key and
// CHAMPION_MARGIN_MAP50_95 -- a real .env's real margin once happened to equal a fake noise floor
// in one Python test, failing it for a reason that had nothing to do with what it actually checked.
// Local tests must run with a minimal environment instead.

test("minimalTestEnv keeps only PATH and HOME, dropping every other variable", () => {
  const env = minimalTestEnv({
    PATH: "/usr/bin:/bin",
    HOME: "/Users/test",
    OMEGA_MODEL: "anthropic:claude-opus-5-5",
    ANTHROPIC_API_KEY: "sk-super-secret",
    CHAMPION_MARGIN_MAP50_95: "0.01",
    BUSI_ZIP_PATH: "/data/busi.zip"
  });

  assert.deepEqual(env, { PATH: "/usr/bin:/bin", HOME: "/Users/test" });
});

test("minimalTestEnv omits PATH or HOME entirely when either is unset, rather than setting it to undefined", () => {
  assert.deepEqual(minimalTestEnv({ ANTHROPIC_API_KEY: "sk-secret" }), {});
  assert.deepEqual(minimalTestEnv({ PATH: "/usr/bin" }), { PATH: "/usr/bin" });
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-local-tests-env-"));
  mkdirSync(join(dir, "vision"), { recursive: true });
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("defaultRunLocalTests never passes a secret-shaped process environment variable through to the local test run", () => {
  // FAKE_PYTHON_ENV_CHECK_PATH stands in for `python -m pytest -q`: it exits 0 only when neither
  // CHAMPION_MARGIN_MAP50_95 nor SUPER_SECRET_API_KEY reached its own environment. Setting both on
  // THIS process (as a real .env-loaded `npm run shift` would) and still getting `passed: true`
  // back proves defaultRunLocalTests's child process never saw them.
  const previousMargin = process.env.CHAMPION_MARGIN_MAP50_95;
  const previousSecret = process.env.SUPER_SECRET_API_KEY;
  process.env.CHAMPION_MARGIN_MAP50_95 = "0.01";
  process.env.SUPER_SECRET_API_KEY = "sk-should-never-leak";
  try {
    const result = defaultRunLocalTests(dir, FAKE_PYTHON_ENV_CHECK_PATH);
    assert.equal(result.passed, true, result.output);
  } finally {
    if (previousMargin === undefined) delete process.env.CHAMPION_MARGIN_MAP50_95;
    else process.env.CHAMPION_MARGIN_MAP50_95 = previousMargin;
    if (previousSecret === undefined) delete process.env.SUPER_SECRET_API_KEY;
    else process.env.SUPER_SECRET_API_KEY = previousSecret;
  }
});

test("defaultRunLocalTests would fail if it DID leak a secret-shaped var (proves the fake script is a real check, not a no-op)", () => {
  // A control case: without going through defaultRunLocalTests's own minimal-env wiring, directly
  // invoking the fake script with the real (unfiltered) environment must fail, confirming the
  // fixture genuinely detects a leak rather than always passing.
  const previousMargin = process.env.CHAMPION_MARGIN_MAP50_95;
  process.env.CHAMPION_MARGIN_MAP50_95 = "0.01";
  try {
    assert.throws(() =>
      execFileSync(FAKE_PYTHON_ENV_CHECK_PATH, ["-m", "pytest", "-q"], { cwd: dir, encoding: "utf8" })
    );
  } finally {
    if (previousMargin === undefined) delete process.env.CHAMPION_MARGIN_MAP50_95;
    else process.env.CHAMPION_MARGIN_MAP50_95 = previousMargin;
  }
});
