/**
 * Resolves the absolute paths of every executable this project shells out to (`git`, `gh`,
 * `tirion`, the vision Python interpreter), fixing SonarQube typescript:S4036 ("Make sure the
 * PATH variable only contains fixed, unwriteable directories"): calling `execFileSync("git", ...)`
 * lets the OS's PATH lookup decide which `git` actually runs, which a writable PATH entry could
 * hijack. Every child-process call in this project instead resolves its binary through this
 * module first and passes the resulting absolute path to `execFileSync`/`spawnSync` directly, so
 * PATH is never consulted at the point of the call.
 *
 * Each getter reads its own environment variable (`GIT_BIN`, `GH_BIN`, `TIRION_BIN`,
 * `VISION_PYTHON`), falling back to this Mac's known install location when unset, and validates
 * the result before returning it: the path must be absolute, must exist, and must be executable
 * (checked with `fs.accessSync(path, fs.constants.X_OK)`, which also catches a path that exists
 * but is not a file a process can be started from). A path that fails any of those checks throws
 * `InvalidBinPathError` immediately, rather than letting a later `execFileSync`/`spawnSync` call
 * fail with a less specific error or, worse, silently fall back to a PATH lookup.
 */

import { accessSync, constants as fsConstants, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute } from "node:path";

export class InvalidBinPathError extends Error {
  constructor(
    public readonly envName: string,
    public readonly path: string,
    reason: string
  ) {
    super(`${envName}=${path} is not usable: ${reason}`);
    this.name = "InvalidBinPathError";
  }
}

/** Expands a leading `~` or `~/` to the current user's home directory; any other path is returned
 * unchanged. Only a leading `~` is special-cased (as every POSIX shell does), not one elsewhere in
 * the string. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  if (path.startsWith("~/")) return `${homedir()}${path.slice(1)}`;
  return path;
}

/** Validates that `path` is an absolute, existing, executable file. Throws `InvalidBinPathError`
 * (naming `envName`, for a clear message) on the first check that fails. Returns `path` unchanged
 * on success, so callers can use this as a pass-through validation step. */
export function requireExecutablePath(envName: string, path: string): string {
  if (!isAbsolute(path)) {
    throw new InvalidBinPathError(envName, path, "must be an absolute path");
  }
  if (!existsSync(path)) {
    throw new InvalidBinPathError(envName, path, "does not exist");
  }
  if (!statSync(path).isFile()) {
    throw new InvalidBinPathError(envName, path, "is not a regular file");
  }
  try {
    accessSync(path, fsConstants.X_OK);
  } catch {
    throw new InvalidBinPathError(envName, path, "is not executable");
  }
  return path;
}

/** Reads `envName`, falling back to `defaultPath` when unset or empty, expands a leading `~`, and
 * validates the result with `requireExecutablePath`. */
function resolveBin(envName: string, defaultPath: string): string {
  const raw = process.env[envName];
  const candidate = raw === undefined || raw === "" ? defaultPath : raw;
  return requireExecutablePath(envName, expandHome(candidate));
}

// Defaults for this project's own development Mac (Homebrew on Apple Silicon, and Tirion's
// default user-local install location); every one is overridable via its env var for a different
// machine or CI image.
const DEFAULT_GIT_BIN = "/opt/homebrew/bin/git";
const DEFAULT_GH_BIN = "/opt/homebrew/bin/gh";
const DEFAULT_TIRION_BIN = "~/.local/bin/tirion";

export function getGitBin(): string {
  return resolveBin("GIT_BIN", DEFAULT_GIT_BIN);
}

export function getGhBin(): string {
  return resolveBin("GH_BIN", DEFAULT_GH_BIN);
}

export function getTirionBin(): string {
  return resolveBin("TIRION_BIN", DEFAULT_TIRION_BIN);
}

/** `VISION_PYTHON` has no built-in default (unlike `GIT_BIN`/`GH_BIN`/`TIRION_BIN`): which venv
 * to use is a per-machine, per-project setup choice this project should not silently guess, so an
 * unset `VISION_PYTHON` throws `InvalidBinPathError` naming that variable rather than falling back
 * to a bare `python`/`python3` PATH lookup. */
export function getVisionPythonBin(): string {
  const raw = process.env.VISION_PYTHON;
  if (raw === undefined || raw === "") {
    throw new InvalidBinPathError("VISION_PYTHON", "", "must be set to an absolute interpreter path");
  }
  return requireExecutablePath("VISION_PYTHON", expandHome(raw));
}
