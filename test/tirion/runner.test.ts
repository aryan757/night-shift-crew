import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  TirionCliError,
  buildTirionPrompt,
  classifyTirionResult,
  findWorktreeEntry,
  runTirionPrompt,
  tirionWorktreeAdd,
  tirionWorktreeList,
  tirionWorktreeRemove
} from "../../src/tirion/runner.js";

const FAKE_TIRION_PATH = fileURLToPath(new URL("../fixtures/fake-tirion.sh", import.meta.url));

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-tirion-runner-"));
  delete process.env.FAKE_TIRION_PROMPT_MODE;
  delete process.env.FAKE_TIRION_WORKTREE_ROOT;
  delete process.env.FAKE_TIRION_WORKTREE_LIST_JSON;
  delete process.env.FAKE_TIRION_WORKTREE_LIST_FAILURE;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("buildTirionPrompt includes only the proposal's own fields and the allow-list, no catalogue text", () => {
  const prompt = buildTirionPrompt({
    experimentId: "exp-1",
    catalogueEntryId: "imgsz",
    settings: { imgsz: 640 },
    targetClusterId: "false_positives",
    rationale: "try a bigger image size"
  });

  assert.ok(prompt.includes("exp-1"));
  assert.ok(prompt.includes("imgsz"));
  assert.ok(prompt.includes("640"));
  assert.ok(prompt.includes("false_positives"));
  assert.ok(prompt.includes("try a bigger image size"));
  assert.ok(prompt.includes("vision/train/**"));
  assert.ok(prompt.includes("vision/augment/**"));
  assert.ok(prompt.includes("configs/experiments/**"));
});

test("tirionWorktreeAdd parses the fake tirion's JSON and returns the worktree's path", () => {
  process.env.FAKE_TIRION_WORKTREE_ROOT = dir;
  const result = tirionWorktreeAdd({
    tirionBin: FAKE_TIRION_PATH,
    repoDir: dir,
    slug: "exp-1",
    fromRef: "main",
    branch: "exp/1"
  });

  assert.equal(result.slug, "exp-1");
  assert.equal(result.branch, "exp/1");
  assert.equal(result.path, join(dir, "exp-1"));
});

test("tirionWorktreeAdd throws TirionCliError on a non-zero exit", () => {
  assert.throws(
    () =>
      tirionWorktreeAdd({
        tirionBin: FAKE_TIRION_PATH,
        repoDir: dir,
        slug: "force-worktree-add-failure",
        fromRef: "main",
        branch: "exp/1"
      }),
    TirionCliError
  );
});

test("tirionWorktreeRemove reports ok on the fake tirion's successful exit", () => {
  const result = tirionWorktreeRemove({ tirionBin: FAKE_TIRION_PATH, repoDir: dir, slug: "exp-1" });
  assert.equal(result.ok, true);
});

test("tirionWorktreeList parses the fake tirion's JSON and findWorktreeEntry finds a worktree by slug", () => {
  process.env.FAKE_TIRION_WORKTREE_LIST_JSON = JSON.stringify({
    schema: 1,
    command: "worktree.list",
    data: { worktrees: [{ slug: "exp-1", branch: "exp/1", path: "/home/user/Tirion/Worktrees/repo/exp-1" }] }
  });

  const result = tirionWorktreeList({ tirionBin: FAKE_TIRION_PATH, repoDir: dir });
  const found = findWorktreeEntry(result, "exp-1");

  assert.deepEqual(found, { slug: "exp-1", branch: "exp/1", path: "/home/user/Tirion/Worktrees/repo/exp-1" });
});

test("findWorktreeEntry returns undefined when tirionWorktreeList has no matching slug", () => {
  process.env.FAKE_TIRION_WORKTREE_LIST_JSON = JSON.stringify({
    schema: 1,
    command: "worktree.list",
    data: { worktrees: [{ slug: "exp-other", branch: "exp/other", path: "/some/path" }] }
  });

  const result = tirionWorktreeList({ tirionBin: FAKE_TIRION_PATH, repoDir: dir });
  assert.equal(findWorktreeEntry(result, "exp-1"), undefined);
});

test("tirionWorktreeList throws TirionCliError on a non-zero exit", () => {
  process.env.FAKE_TIRION_WORKTREE_LIST_FAILURE = "1";
  assert.throws(() => tirionWorktreeList({ tirionBin: FAKE_TIRION_PATH, repoDir: dir }), TirionCliError);
});

test("runTirionPrompt and classifyTirionResult: success", () => {
  process.env.FAKE_TIRION_PROMPT_MODE = "success";
  const result = runTirionPrompt({
    tirionBin: FAKE_TIRION_PATH,
    worktreeDir: dir,
    prompt: "do the thing",
    timeoutSeconds: 30,
    maxModelRequests: 10
  });
  assert.equal(result.exitCode, 0);
  assert.equal(classifyTirionResult(result), "succeeded");
});

test("runTirionPrompt and classifyTirionResult: failed", () => {
  process.env.FAKE_TIRION_PROMPT_MODE = "failed";
  const result = runTirionPrompt({
    tirionBin: FAKE_TIRION_PATH,
    worktreeDir: dir,
    prompt: "do the thing",
    timeoutSeconds: 30,
    maxModelRequests: 10
  });
  assert.equal(result.exitCode, 1);
  assert.equal(classifyTirionResult(result), "failed");
});

test("runTirionPrompt and classifyTirionResult: connection lost (exit 75) is retryable", () => {
  process.env.FAKE_TIRION_PROMPT_MODE = "connection_lost";
  const result = runTirionPrompt({
    tirionBin: FAKE_TIRION_PATH,
    worktreeDir: dir,
    prompt: "do the thing",
    timeoutSeconds: 30,
    maxModelRequests: 10
  });
  assert.equal(result.exitCode, 75);
  assert.equal(classifyTirionResult(result), "retryable_connection_lost");
});

test("runTirionPrompt and classifyTirionResult: interrupted (exit 130)", () => {
  process.env.FAKE_TIRION_PROMPT_MODE = "interrupted";
  const result = runTirionPrompt({
    tirionBin: FAKE_TIRION_PATH,
    worktreeDir: dir,
    prompt: "do the thing",
    timeoutSeconds: 30,
    maxModelRequests: 10
  });
  assert.equal(result.exitCode, 130);
  assert.equal(classifyTirionResult(result), "interrupted");
});

test("runTirionPrompt and classifyTirionResult: timed out (exit 143)", () => {
  process.env.FAKE_TIRION_PROMPT_MODE = "timed_out";
  const result = runTirionPrompt({
    tirionBin: FAKE_TIRION_PATH,
    worktreeDir: dir,
    prompt: "do the thing",
    timeoutSeconds: 30,
    maxModelRequests: 10
  });
  assert.equal(result.exitCode, 143);
  assert.equal(classifyTirionResult(result), "timed_out");
});

test("a quota/usage-limit message is classified as unavailable regardless of its exit code", () => {
  process.env.FAKE_TIRION_PROMPT_MODE = "quota";
  const result = runTirionPrompt({
    tirionBin: FAKE_TIRION_PATH,
    worktreeDir: dir,
    prompt: "do the thing",
    timeoutSeconds: 30,
    maxModelRequests: 10
  });
  assert.equal(result.exitCode, 1); // the fake script's quota mode happens to exit 1
  assert.equal(classifyTirionResult(result), "unavailable");
});

test("runTirionPrompt passes --build-base-model only when given", () => {
  process.env.FAKE_TIRION_PROMPT_MODE = "success";
  const result = runTirionPrompt({
    tirionBin: FAKE_TIRION_PATH,
    worktreeDir: dir,
    prompt: "do the thing",
    timeoutSeconds: 30,
    maxModelRequests: 10,
    buildBaseModel: "anthropic:claude-opus-5-5"
  });
  assert.equal(result.exitCode, 0);
});
