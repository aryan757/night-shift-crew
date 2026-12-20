import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { InvalidBinPathError } from "../../src/config/bins.js";
import {
  CAFFEINATE_REMINDER,
  checkBinsResolvable,
  checkChampionMargin,
  checkDirectoryExists,
  checkGhAuth,
  checkMainCheckoutClean,
  checkOmegaModelAndApiKey,
  runStartupChecks,
  StartupCheckError
} from "../../src/shift/startup-checks.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-startup-checks-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("checkBinsResolvable collects one problem per binary that fails to resolve", () => {
  const problems = checkBinsResolvable({
    getGitBin: () => "/usr/bin/git",
    getGhBin: () => {
      throw new InvalidBinPathError("GH_BIN", "/nope/gh", "does not exist");
    },
    getTirionBin: () => "/usr/local/bin/tirion",
    getVisionPythonBin: () => {
      throw new InvalidBinPathError("VISION_PYTHON", "", "must be set to an absolute interpreter path");
    }
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0]!, /gh: .*does not exist/);
  assert.match(problems[1]!, /VISION_PYTHON: .*must be set/);
});

test("checkBinsResolvable reports no problems when every binary resolves", () => {
  const problems = checkBinsResolvable({
    getGitBin: () => "/usr/bin/git",
    getGhBin: () => "/usr/bin/gh",
    getTirionBin: () => "/usr/local/bin/tirion",
    getVisionPythonBin: () => "/usr/bin/python3"
  });
  assert.deepEqual(problems, []);
});

test("checkOmegaModelAndApiKey requires OMEGA_MODEL to be set", () => {
  const problems = checkOmegaModelAndApiKey({});
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /OMEGA_MODEL is not set/);
});

test("checkOmegaModelAndApiKey rejects a malformed provider:model string", () => {
  const problems = checkOmegaModelAndApiKey({ OMEGA_MODEL: "not-a-provider-model" });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /not a well-formed/);
});

test("checkOmegaModelAndApiKey rejects an unknown provider", () => {
  const problems = checkOmegaModelAndApiKey({ OMEGA_MODEL: "mistral:some-model" });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /not one this project knows/);
});

test("checkOmegaModelAndApiKey requires the matching provider API key", () => {
  const anthropicProblems = checkOmegaModelAndApiKey({ OMEGA_MODEL: "anthropic:claude-opus-5-5" });
  assert.equal(anthropicProblems.length, 1);
  assert.match(anthropicProblems[0]!, /ANTHROPIC_API_KEY/);

  const openaiProblems = checkOmegaModelAndApiKey({ OMEGA_MODEL: "openai:gpt-4o-mini" });
  assert.equal(openaiProblems.length, 1);
  assert.match(openaiProblems[0]!, /OPENAI_API_KEY/);
});

test("checkOmegaModelAndApiKey passes once both OMEGA_MODEL and the matching key are set", () => {
  const problems = checkOmegaModelAndApiKey({
    OMEGA_MODEL: "anthropic:claude-opus-5-5",
    ANTHROPIC_API_KEY: "sk-test"
  });
  assert.deepEqual(problems, []);
});

test("checkChampionMargin fails when champion.json is missing", () => {
  const problems = checkChampionMargin(join(dir, "champion.json"), 0.03);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /does not exist/);
});

test("checkChampionMargin fails when the env margin does not exceed champion.json's measured noise", () => {
  const path = join(dir, "champion.json");
  writeFileSync(path, JSON.stringify({ noise_floor_map50_95: 0.02 }));
  const problems = checkChampionMargin(path, 0.01);
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /must be greater than/);
});

test("checkChampionMargin passes when the env margin exceeds champion.json's measured noise", () => {
  const path = join(dir, "champion.json");
  writeFileSync(path, JSON.stringify({ noise_floor_map50_95: 0.01 }));
  assert.deepEqual(checkChampionMargin(path, 0.03), []);
});

test("checkChampionMargin ignores any championMarginMap5095 stored inside champion.json itself", () => {
  // A stale/mismatched copy left in champion.json by an older version of this project, or copied
  // in by hand, must never override the live CHAMPION_MARGIN_MAP50_95 value this check is given.
  const path = join(dir, "champion.json");
  writeFileSync(path, JSON.stringify({ championMarginMap5095: 999, noise_floor_map50_95: 0.01 }));
  assert.deepEqual(checkChampionMargin(path, 0.02), [], "the env value (0.02 > 0.01) decides, not the stored 999");
  assert.deepEqual(
    checkChampionMargin(path, 0.005),
    [
      "CHAMPION_MARGIN_MAP50_95 (0.005) must be greater than champion.json's measured noise_floor_map50_95 (0.01)"
    ],
    "the env value (0.005 < 0.01) decides, not the stored 999"
  );
});

test("checkGhAuth reports a problem when the fake gh command exits non-zero", () => {
  const problems = checkGhAuth("/usr/bin/gh", () => {
    throw new Error("not logged in");
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /gh auth status failed/);
});

test("checkGhAuth passes when the fake gh command succeeds", () => {
  assert.deepEqual(checkGhAuth("/usr/bin/gh", () => "Logged in to github.com"), []);
});

test("checkMainCheckoutClean reports a dirty checkout and the wrong branch", () => {
  const problems = checkMainCheckoutClean("/usr/bin/git", "/repo", "main", (_bin, args) => {
    if (args[0] === "status") return " M dirty-file.ts\n";
    return "feature-branch\n";
  });
  assert.equal(problems.length, 2);
  assert.match(problems[0]!, /is not clean/);
  assert.match(problems[1]!, /is on branch "feature-branch"/);
});

test("checkMainCheckoutClean asks git status for TRACKED changes only, ignoring untracked files", () => {
  const calls: Array<readonly string[]> = [];
  checkMainCheckoutClean("/usr/bin/git", "/repo", "main", (_bin, args) => {
    calls.push([...args]);
    return args[0] === "status" ? "" : "main\n";
  });
  const statusCall = calls.find((args) => args[0] === "status");
  assert.deepEqual(statusCall, ["status", "--porcelain", "--untracked-files=no"]);
});

test("checkMainCheckoutClean passes for a clean checkout on main", () => {
  const problems = checkMainCheckoutClean("/usr/bin/git", "/repo", "main", (_bin, args) => {
    if (args[0] === "status") return "";
    return "main\n";
  });
  assert.deepEqual(problems, []);
});

test("checkMainCheckoutClean passes even when untracked-only output would otherwise look dirty", () => {
  // A real `git status --porcelain` lists untracked files with a "??" prefix; this check asks for
  // --untracked-files=no, so its own fake never needs to return one -- but a fake that (wrongly)
  // returns one anyway must still be read as "not clean", since the check trusts whatever its
  // injected runFn returns rather than re-filtering it itself.
  const problems = checkMainCheckoutClean("/usr/bin/git", "/repo", "main", (_bin, args) => {
    if (args[0] === "status") return "?? untracked-file.txt\n";
    return "main\n";
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0]!, /is not clean/);
});

test("checkDirectoryExists reports every failure mode", () => {
  assert.match(checkDirectoryExists("VISION_WORK_DIR", undefined)[0]!, /is not set/);
  assert.match(
    checkDirectoryExists("VISION_WORK_DIR", "/nope", () => false)[0]!,
    /does not exist/
  );
  assert.match(
    checkDirectoryExists(
      "VISION_WORK_DIR",
      join(dir, "a-file"),
      () => true,
      () => ({ isDirectory: () => false })
    )[0]!,
    /is not a directory/
  );
});

test("checkDirectoryExists passes for a real directory", () => {
  const workDir = join(dir, "work");
  mkdirSync(workDir);
  assert.deepEqual(checkDirectoryExists("VISION_WORK_DIR", workDir), []);
});

test("runStartupChecks throws StartupCheckError naming every problem at once", () => {
  assert.throws(
    () =>
      runStartupChecks({
        env: {},
        repoDir: "/repo",
        championJsonPath: join(dir, "missing-champion.json"),
        championMarginMap5095: 0.03,
        visionWorkDir: undefined,
        visionDataDir: undefined,
        resolveFns: {
          getGitBin: () => "/usr/bin/git",
          getGhBin: () => "/usr/bin/gh",
          getTirionBin: () => "/usr/local/bin/tirion",
          getVisionPythonBin: () => {
            throw new InvalidBinPathError("VISION_PYTHON", "", "must be set");
          }
        },
        ghAuthRunFn: () => "ok",
        gitRunFn: () => ""
      }),
    (error: unknown) => {
      assert.ok(error instanceof StartupCheckError);
      assert.ok(error.problems.length >= 4);
      return true;
    }
  );
});

test("runStartupChecks returns ok with the caffeinate reminder when every check passes", () => {
  const championJsonPath = join(dir, "champion.json");
  writeFileSync(championJsonPath, JSON.stringify({ noise_floor_map50_95: 0.01 }));
  const workDir = join(dir, "work");
  const dataDir = join(dir, "data");
  mkdirSync(workDir);
  mkdirSync(dataDir);

  const result = runStartupChecks({
    env: { OMEGA_MODEL: "anthropic:claude-opus-5-5", ANTHROPIC_API_KEY: "sk-test" },
    repoDir: "/repo",
    championJsonPath,
    championMarginMap5095: 0.03,
    visionWorkDir: workDir,
    visionDataDir: dataDir,
    resolveFns: {
      getGitBin: () => "/usr/bin/git",
      getGhBin: () => "/usr/bin/gh",
      getTirionBin: () => "/usr/local/bin/tirion",
      getVisionPythonBin: () => "/usr/bin/python3"
    },
    ghAuthRunFn: () => "Logged in to github.com",
    gitRunFn: (_bin, args) => (args[0] === "status" ? "" : "main\n")
  });

  assert.equal(result.ok, true);
  assert.equal(result.caffeinateReminder, CAFFEINATE_REMINDER);
});
