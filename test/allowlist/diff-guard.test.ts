import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  checkPathsAgainstAllowList,
  commitAllWorktreeChanges,
  isPathAllowed,
  runDiffGuard
} from "../../src/allowlist/diff-guard.js";

function git(repoDir: string, args: string[]): string {
  return execFileSync("git", args, { cwd: repoDir, encoding: "utf8" });
}

function initRepoWithMainBranch(repoDir: string): void {
  git(repoDir, ["init", "-q"]);
  git(repoDir, ["config", "user.email", "test@example.invalid"]);
  git(repoDir, ["config", "user.name", "Test"]);
}

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-diff-guard-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("isPathAllowed accepts every allowed prefix and a nested path under it", () => {
  assert.equal(isPathAllowed("vision/train/trainer.py"), true);
  assert.equal(isPathAllowed("vision/train/sub/deeper.py"), true);
  assert.equal(isPathAllowed("vision/augment/pipeline.py"), true);
  assert.equal(isPathAllowed("configs/experiments/exp-1.json"), true);
});

test("isPathAllowed rejects a path outside the allow-list, including a near-miss", () => {
  assert.equal(isPathAllowed("src/workflow.ts"), false);
  assert.equal(isPathAllowed(".github/workflows/ci.yml"), false);
  assert.equal(isPathAllowed("vision/tests/test_trainer.py"), false);
  assert.equal(isPathAllowed("champion.json"), false);
  assert.equal(isPathAllowed("data/split.json"), false);
  assert.equal(isPathAllowed("vision/eval/evaluate.py"), false);
  assert.equal(isPathAllowed("sonar-project.properties"), false);
  // A near-miss name that merely starts with the same characters, not the same directory.
  assert.equal(isPathAllowed("vision/trainer.py"), false);
  assert.equal(isPathAllowed("configs/experiments.json"), false);
});

test("checkPathsAgainstAllowList is ok when every path is allowed", () => {
  const result = checkPathsAgainstAllowList(["vision/train/a.py", "configs/experiments/exp-1.json"]);
  assert.equal(result.ok, true);
  assert.deepEqual(result.violatingPaths, []);
});

test("checkPathsAgainstAllowList is ok on an empty diff", () => {
  const result = checkPathsAgainstAllowList([]);
  assert.equal(result.ok, true);
});

test("checkPathsAgainstAllowList rejects and lists every out-of-allow-list path", () => {
  const result = checkPathsAgainstAllowList([
    "vision/train/a.py",
    "src/workflow.ts",
    "data/split.json"
  ]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.violatingPaths, ["src/workflow.ts", "data/split.json"]);
});

test("runDiffGuard uses the injected gitDiffNameOnly function and checks its result", () => {
  const calls: Array<[string, string, string]> = [];
  const fakeGitDiff = (repoDir: string, baseRef: string, headRef: string) => {
    calls.push([repoDir, baseRef, headRef]);
    return ["vision/train/a.py"];
  };

  const result = runDiffGuard("/repo", "main", "exp/1", fakeGitDiff);
  assert.equal(result.ok, true);
  assert.deepEqual(calls, [["/repo", "main", "exp/1"]]);
});

test("runDiffGuard rejects when the injected diff includes a disallowed path", () => {
  const fakeGitDiff = () => ["champion.json", "vision/train/a.py"];
  const result = runDiffGuard("/repo", "main", "exp/2", fakeGitDiff);
  assert.equal(result.ok, false);
  assert.deepEqual(result.violatingPaths, ["champion.json"]);
});

test("runDiffGuard against a REAL git repo catches a rename whose OLD path is protected, via --no-renames", () => {
  initRepoWithMainBranch(dir);
  mkdirSync(join(dir, "vision", "eval"), { recursive: true });
  mkdirSync(join(dir, "vision", "train"), { recursive: true });
  writeFileSync(join(dir, "vision", "eval", "evaluate.py"), "x = 1\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "init"]);
  git(dir, ["branch", "-M", "main"]);

  git(dir, ["checkout", "-qb", "exp/rename"]);
  git(dir, ["mv", "vision/eval/evaluate.py", "vision/train/evaluate.py"]);
  git(dir, ["commit", "-qm", "rename evaluate.py into the allow-listed train dir"]);

  const result = runDiffGuard(dir, "main", "exp/rename");

  // Without --no-renames, git would report only vision/train/evaluate.py (allow-listed) and miss
  // that vision/eval/evaluate.py -- protected evaluation code -- was also touched by the rename.
  assert.deepEqual([...result.changedPaths].sort(), ["vision/eval/evaluate.py", "vision/train/evaluate.py"]);
  assert.equal(result.ok, false);
  assert.deepEqual(result.violatingPaths, ["vision/eval/evaluate.py"]);
});

test("commitAllWorktreeChanges stages and commits an untracked file, and reports the worktree clean afterward", () => {
  initRepoWithMainBranch(dir);
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "init"]);
  git(dir, ["branch", "-M", "main"]);
  git(dir, ["checkout", "-qb", "exp/untracked"]);

  mkdirSync(join(dir, "vision", "train"), { recursive: true });
  writeFileSync(join(dir, "vision", "train", "new_file.py"), "y = 1\n"); // untracked, allow-listed

  const result = commitAllWorktreeChanges(dir, "commit everything Tirion changed");

  assert.equal(result.committed, true);
  assert.equal(result.clean, true);
  assert.equal(result.remainingStatus, "");

  const diffResult = runDiffGuard(dir, "main", "exp/untracked");
  assert.equal(diffResult.ok, true);
  assert.deepEqual([...diffResult.changedPaths], ["vision/train/new_file.py"]);
});

test("an untracked file OUTSIDE the allow-list is invisible to the diff guard until committed, then caught", () => {
  initRepoWithMainBranch(dir);
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "init"]);
  git(dir, ["branch", "-M", "main"]);
  git(dir, ["checkout", "-qb", "exp/untracked-outside"]);

  // An untracked file Tirion "left behind" outside the allow-list, never added to git itself.
  writeFileSync(join(dir, "evil.txt"), "not allowed\n");

  // Before any commit, git diff sees nothing at all: an uncommitted, untracked file is invisible
  // to `git diff <ref>...<ref>`, so the guard alone, run first, would wrongly pass this attempt.
  const beforeCommit = runDiffGuard(dir, "main", "exp/untracked-outside");
  assert.equal(beforeCommit.ok, true);
  assert.deepEqual([...beforeCommit.changedPaths], []);

  // commitAllWorktreeChanges (git add -A + commit) must run first, exactly as the real fixer
  // pipeline does, so the diff guard actually sees this file.
  const commitResult = commitAllWorktreeChanges(dir, "commit everything Tirion changed");
  assert.equal(commitResult.committed, true);
  assert.equal(commitResult.clean, true);

  const afterCommit = runDiffGuard(dir, "main", "exp/untracked-outside");
  assert.equal(afterCommit.ok, false);
  assert.deepEqual([...afterCommit.changedPaths], ["evil.txt"]);
  assert.deepEqual([...afterCommit.violatingPaths], ["evil.txt"]);
});

test("commitAllWorktreeChanges on an already-clean worktree commits nothing and stays clean", () => {
  initRepoWithMainBranch(dir);
  writeFileSync(join(dir, "README.md"), "hello\n");
  git(dir, ["add", "-A"]);
  git(dir, ["commit", "-qm", "init"]);

  const result = commitAllWorktreeChanges(dir, "nothing to commit");
  assert.equal(result.committed, false);
  assert.equal(result.clean, true);
});

test("commitAllWorktreeChanges uses the injected runGitFn and passes add -A then commit -m", () => {
  const calls: string[][] = [];
  const fakeRunGit = (_repoDir: string, args: readonly string[]) => {
    calls.push([...args]);
    if (args[0] === "status") return calls.length <= 1 ? " M somefile\n" : "";
    return "";
  };

  const result = commitAllWorktreeChanges("/repo", "my message", fakeRunGit);

  assert.equal(result.committed, true);
  assert.equal(result.clean, true);
  assert.deepEqual(calls, [
    ["status", "--porcelain"],
    ["add", "-A"],
    ["commit", "-m", "my message"],
    ["status", "--porcelain"]
  ]);
});

test("commitAllWorktreeChanges reports not clean when status still shows something after commit", () => {
  const fakeRunGit = (_repoDir: string, args: readonly string[]) => {
    if (args[0] === "status") return "?? stray-file\n";
    return "";
  };

  const result = commitAllWorktreeChanges("/repo", "my message", fakeRunGit);
  assert.equal(result.clean, false);
  assert.equal(result.remainingStatus, "?? stray-file\n");
});
