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
 * `VISION_PYTHON`). When the variable is unset or empty, it falls back to the FIRST existing
 * executable from a fixed, absolute candidate list for that binary (one entry per OS/package-
 * manager layout this project runs on: Homebrew on macOS, Homebrew/local on Linux, and the
 * distro's own /usr/bin) -- never a PATH search: every candidate is itself an absolute path,
 * tried in order with `fs.existsSync`, so no writable directory on PATH is ever consulted. An
 * explicit env value is never matched against the candidate list; it is validated on its own and
 * must itself be absolute, existing and executable, or the lookup fails loudly rather than
 * silently falling back to a default. The path must be absolute, must exist, and must be
 * executable (checked with `fs.accessSync(path, fs.constants.X_OK)`, which also catches a path
 * that exists but is not a file a process can be started from). A path that fails any of those
 * checks throws `InvalidBinPathError` immediately, rather than letting a later
 * `execFileSync`/`spawnSync` call fail with a less specific error or, worse, silently fall back to
 * a PATH lookup.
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

/** Fixed, absolute candidate paths for each binary this project shells out to, one entry per
 * OS/package-manager layout it runs on. Never a PATH search: every entry here is itself an
 * absolute path, and `firstExisting` only ever calls `fs.existsSync` on these literal strings. */
export const GIT_BIN_CANDIDATES: readonly string[] = Object.freeze([
  "/opt/homebrew/bin/git", // macOS, Homebrew on Apple Silicon
  "/usr/local/bin/git", // macOS, Homebrew on Intel (or a local install)
  "/usr/bin/git" // Linux distros, including GitHub Actions' ubuntu-latest runners
]);

export const GH_BIN_CANDIDATES: readonly string[] = Object.freeze([
  "/opt/homebrew/bin/gh",
  "/usr/local/bin/gh",
  "/usr/bin/gh"
]);

/** `~/.local/bin/tirion` expanded eagerly (not lazily like `expandHome` elsewhere), since this is
 * a candidate-list entry evaluated once at module load, before any env var is read. */
export const TIRION_BIN_CANDIDATES: readonly string[] = Object.freeze([expandHome("~/.local/bin/tirion")]);

/** The first candidate in `candidates` that exists on disk, or `undefined` if none do. Existence
 * only -- not executability -- so the caller's own `requireExecutablePath` call still reports a
 * precise reason (not executable, not a regular file, ...) for whichever candidate is chosen. */
export function firstExisting(candidates: readonly string[]): string | undefined {
  return candidates.find((candidate) => existsSync(candidate));
}

/** Reads `envName`; when set and non-empty, validates that value directly (never matched against
 * `candidates`). When unset or empty, picks the first existing path in `candidates` (see
 * `firstExisting`) and validates that instead, throwing `InvalidBinPathError` naming `envName` if
 * none of the candidates exist either. */
function resolveBin(envName: string, candidates: readonly string[]): string {
  const raw = process.env[envName];
  if (raw !== undefined && raw !== "") {
    return requireExecutablePath(envName, expandHome(raw));
  }
  const found = firstExisting(candidates);
  if (found === undefined) {
    throw new InvalidBinPathError(
      envName,
      candidates.join(", "),
      "none of the known candidate paths exist; set this variable explicitly"
    );
  }
  return requireExecutablePath(envName, found);
}

export function getGitBin(): string {
  return resolveBin("GIT_BIN", GIT_BIN_CANDIDATES);
}

export function getGhBin(): string {
  return resolveBin("GH_BIN", GH_BIN_CANDIDATES);
}

export function getTirionBin(): string {
  return resolveBin("TIRION_BIN", TIRION_BIN_CANDIDATES);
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
