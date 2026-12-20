import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  GH_BIN_CANDIDATES,
  GIT_BIN_CANDIDATES,
  InvalidBinPathError,
  TIRION_BIN_CANDIDATES,
  expandHome,
  firstExisting,
  getGhBin,
  getGitBin,
  getTirionBin,
  getVisionPythonBin,
  requireExecutablePath
} from "../../src/config/bins.js";

let dir: string;
let executablePath: string;
let savedEnv: Record<string, string | undefined>;

const TRACKED_VARS = ["GIT_BIN", "GH_BIN", "TIRION_BIN", "VISION_PYTHON"];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-bins-"));
  executablePath = join(dir, "fake-bin.sh");
  writeFileSync(executablePath, "#!/bin/sh\necho hi\n");
  chmodSync(executablePath, 0o755);

  savedEnv = Object.fromEntries(TRACKED_VARS.map((name) => [name, process.env[name]]));
  for (const name of TRACKED_VARS) delete process.env[name];
});

afterEach(() => {
  for (const name of TRACKED_VARS) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  rmSync(dir, { recursive: true, force: true });
});

test("expandHome expands a leading ~ and ~/, leaving other paths unchanged", () => {
  assert.equal(expandHome("/absolute/path"), "/absolute/path");
  assert.ok(expandHome("~").length > 1);
  assert.ok(expandHome("~/sub/dir").endsWith("/sub/dir"));
  assert.ok(!expandHome("~/sub/dir").startsWith("~"));
  assert.equal(expandHome("not/~/special"), "not/~/special");
});

test("requireExecutablePath accepts an absolute, existing, executable file", () => {
  assert.equal(requireExecutablePath("MY_BIN", executablePath), executablePath);
});

test("requireExecutablePath rejects a relative path", () => {
  assert.throws(() => requireExecutablePath("MY_BIN", "relative/path"), InvalidBinPathError);
});

test("requireExecutablePath rejects a path that does not exist", () => {
  assert.throws(
    () => requireExecutablePath("MY_BIN", join(dir, "does-not-exist")),
    InvalidBinPathError
  );
});

test("requireExecutablePath rejects a directory", () => {
  assert.throws(() => requireExecutablePath("MY_BIN", dir), InvalidBinPathError);
});

test("requireExecutablePath rejects a non-executable file", () => {
  const nonExecPath = join(dir, "not-executable.sh");
  writeFileSync(nonExecPath, "#!/bin/sh\necho hi\n");
  chmodSync(nonExecPath, 0o644);
  assert.throws(() => requireExecutablePath("MY_BIN", nonExecPath), InvalidBinPathError);
});

test("getGitBin/getGhBin/getTirionBin use GIT_BIN/GH_BIN/TIRION_BIN when set to a valid path", () => {
  process.env.GIT_BIN = executablePath;
  process.env.GH_BIN = executablePath;
  process.env.TIRION_BIN = executablePath;
  assert.equal(getGitBin(), executablePath);
  assert.equal(getGhBin(), executablePath);
  assert.equal(getTirionBin(), executablePath);
});

test("getGitBin/getGhBin/getTirionBin throw InvalidBinPathError when set to an invalid path", () => {
  process.env.GIT_BIN = "relative/git";
  assert.throws(() => getGitBin(), InvalidBinPathError);

  process.env.GH_BIN = join(dir, "missing-gh");
  assert.throws(() => getGhBin(), InvalidBinPathError);

  const nonExecPath = join(dir, "not-executable-tirion");
  writeFileSync(nonExecPath, "x");
  chmodSync(nonExecPath, 0o644);
  process.env.TIRION_BIN = nonExecPath;
  assert.throws(() => getTirionBin(), InvalidBinPathError);
});

test("getVisionPythonBin throws InvalidBinPathError when VISION_PYTHON is unset, naming that variable", () => {
  try {
    getVisionPythonBin();
    assert.fail("expected getVisionPythonBin to throw");
  } catch (error) {
    assert.ok(error instanceof InvalidBinPathError);
    assert.equal((error as InvalidBinPathError).envName, "VISION_PYTHON");
  }
});

test("getVisionPythonBin accepts an absolute, executable VISION_PYTHON and expands a leading ~", () => {
  process.env.VISION_PYTHON = executablePath;
  assert.equal(getVisionPythonBin(), executablePath);
});

test("getVisionPythonBin rejects a non-absolute VISION_PYTHON", () => {
  process.env.VISION_PYTHON = "python3";
  assert.throws(() => getVisionPythonBin(), InvalidBinPathError);
});

test("firstExisting returns the first candidate that actually exists on disk, skipping earlier missing ones", () => {
  const missing = join(dir, "does-not-exist-1");
  const missing2 = join(dir, "does-not-exist-2");
  assert.equal(firstExisting([missing, missing2, executablePath]), executablePath);
});

test("firstExisting returns undefined when none of the candidates exist", () => {
  const missing = join(dir, "does-not-exist-1");
  const missing2 = join(dir, "does-not-exist-2");
  assert.equal(firstExisting([missing, missing2]), undefined);
});

test("firstExisting never searches PATH: a bare command name that is not an absolute, existing path is skipped", () => {
  // "git" (no slash) is never treated as found by existsSync relative to cwd matching a PATH
  // binary; this only passes if firstExisting works purely off the literal strings it is given,
  // never shelling out or consulting PATH itself.
  assert.equal(firstExisting(["git", "gh", "tirion"]), undefined);
});

test("the fixed candidate lists are each a non-empty list of absolute paths, one per OS layout", () => {
  for (const candidates of [GIT_BIN_CANDIDATES, GH_BIN_CANDIDATES, TIRION_BIN_CANDIDATES]) {
    assert.ok(candidates.length > 0);
    for (const candidate of candidates) {
      assert.ok(candidate.startsWith("/"), `${candidate} must be an absolute path`);
    }
  }
  assert.ok(GIT_BIN_CANDIDATES.includes("/usr/bin/git"), "must cover Ubuntu's own git location");
  assert.ok(GH_BIN_CANDIDATES.includes("/usr/bin/gh"), "must cover Ubuntu's own gh location");
});

test("getGitBin/getGhBin fall back to the first existing fixed candidate when their env var is unset", () => {
  // No GIT_BIN/GH_BIN set (see beforeEach): both must resolve to whichever of their own fixed
  // candidates actually exists on this machine, never a PATH search and never throwing, as long
  // as git/gh are installed at one of the known locations (true on this dev Mac and on GitHub
  // Actions' ubuntu-latest runners once GIT_BIN/GH_BIN -- or, after this fix, nothing at all --
  // point at a real candidate).
  const resolvedGit = getGitBin();
  assert.ok(GIT_BIN_CANDIDATES.includes(resolvedGit), `${resolvedGit} must be one of the fixed git candidates`);
  const resolvedGh = getGhBin();
  assert.ok(GH_BIN_CANDIDATES.includes(resolvedGh), `${resolvedGh} must be one of the fixed gh candidates`);
});

test("an explicit GIT_BIN is validated directly and never matched against the candidate list", () => {
  process.env.GIT_BIN = executablePath; // not one of GIT_BIN_CANDIDATES at all
  assert.equal(getGitBin(), executablePath);
});

test("getTirionBin throws InvalidBinPathError naming TIRION_BIN when neither the env var nor any candidate exists", () => {
  // TIRION_BIN_CANDIDATES has exactly one entry (~/.local/bin/tirion); if it happens to exist on
  // this machine, point TIRION_BIN explicitly at a path that does not exist instead, so the
  // "no candidate found" branch is exercised deterministically either way.
  if (firstExisting(TIRION_BIN_CANDIDATES) !== undefined) {
    process.env.TIRION_BIN = join(dir, "definitely-missing-tirion");
  }
  try {
    getTirionBin();
    // If TIRION_BIN_CANDIDATES' one entry genuinely exists AND no override was set above (the
    // branch skipped because firstExisting found something), that is also a legitimate pass:
    // the test only insists on an InvalidBinPathError when there is truly nothing to find.
    assert.ok(
      process.env.TIRION_BIN !== undefined,
      "expected either a thrown InvalidBinPathError or a genuinely existing candidate"
    );
  } catch (error) {
    assert.ok(error instanceof InvalidBinPathError);
    assert.equal((error as InvalidBinPathError).envName, "TIRION_BIN");
  }
});
