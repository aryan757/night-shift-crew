import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  InvalidBinPathError,
  expandHome,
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
