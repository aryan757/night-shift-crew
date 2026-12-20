import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createPullRequest,
  findExistingPullRequest,
  headCommitSha,
  mergePullRequest,
  openOrReusePullRequest,
  pushBranch
} from "../../src/git/branch-pr.js";

test("pushBranch runs git push -u origin <branch> by default", () => {
  const calls: string[][] = [];
  pushBranch("/repo", "exp/1", (_repoDir, args) => {
    calls.push([...args]);
    return "";
  });
  assert.deepEqual(calls, [["push", "-u", "origin", "exp/1"]]);
});

test("pushBranch uses a custom remote when given", () => {
  const calls: string[][] = [];
  pushBranch(
    "/repo",
    "exp/1",
    (_repoDir, args) => {
      calls.push([...args]);
      return "";
    },
    "upstream"
  );
  assert.deepEqual(calls, [["push", "-u", "upstream", "exp/1"]]);
});

test("headCommitSha trims git rev-parse's output", () => {
  const sha = headCommitSha("/repo", "exp/1", () => "abc123\n");
  assert.equal(sha, "abc123");
});

test("findExistingPullRequest returns undefined when gh pr list returns an empty array", () => {
  const result = findExistingPullRequest("/repo", "exp/1", () => "[]");
  assert.equal(result, undefined);
});

test("findExistingPullRequest returns the first PR's number and url", () => {
  const result = findExistingPullRequest(
    "/repo",
    "exp/1",
    () => JSON.stringify([{ number: 42, url: "https://github.com/o/r/pull/42" }])
  );
  assert.deepEqual(result, { number: 42, url: "https://github.com/o/r/pull/42" });
});

test("createPullRequest parses the PR number from gh pr create's printed URL", () => {
  const result = createPullRequest(
    "/repo",
    "exp/1",
    "main",
    "Experiment exp-1",
    "body",
    () => "https://github.com/o/r/pull/7\n"
  );
  assert.deepEqual(result, { number: 7, url: "https://github.com/o/r/pull/7" });
});

test("createPullRequest throws when gh's output has no parseable PR number", () => {
  assert.throws(
    () => createPullRequest("/repo", "exp/1", "main", "t", "b", () => "something unexpected\n"),
    /Could not parse a PR number/
  );
});

test("openOrReusePullRequest reuses an existing PR for the branch instead of creating a new one", () => {
  const calls: string[][] = [];
  const result = openOrReusePullRequest({
    repoDir: "/repo",
    branch: "exp/1",
    baseBranch: "main",
    title: "t",
    body: "b",
    ghRunFn: (_repoDir, args) => {
      calls.push([...args]);
      if (args[0] === "pr" && args[1] === "list") {
        return JSON.stringify([{ number: 5, url: "https://github.com/o/r/pull/5" }]);
      }
      throw new Error("createPullRequest must not be called when a PR already exists");
    }
  });
  assert.deepEqual(result, { number: 5, url: "https://github.com/o/r/pull/5" });
  assert.equal(calls.filter((call) => call[0] === "pr" && call[1] === "create").length, 0);
});

test("openOrReusePullRequest creates a new PR when none exists yet for the branch", () => {
  const result = openOrReusePullRequest({
    repoDir: "/repo",
    branch: "exp/2",
    baseBranch: "main",
    title: "t",
    body: "b",
    ghRunFn: (_repoDir, args) => {
      if (args[0] === "pr" && args[1] === "list") return "[]";
      if (args[0] === "pr" && args[1] === "create") return "https://github.com/o/r/pull/9\n";
      throw new Error(`unexpected gh args: ${args.join(" ")}`);
    }
  });
  assert.deepEqual(result, { number: 9, url: "https://github.com/o/r/pull/9" });
});

test("openOrReusePullRequest called twice for the same branch never creates two PRs", () => {
  let createCalls = 0;
  const ghRunFn = (_repoDir: string, args: readonly string[]) => {
    if (args[0] === "pr" && args[1] === "list") {
      return createCalls === 0 ? "[]" : JSON.stringify([{ number: 11, url: "https://github.com/o/r/pull/11" }]);
    }
    if (args[0] === "pr" && args[1] === "create") {
      createCalls += 1;
      return "https://github.com/o/r/pull/11\n";
    }
    throw new Error("unexpected args");
  };

  const first = openOrReusePullRequest({ repoDir: "/repo", branch: "exp/3", baseBranch: "main", title: "t", body: "b", ghRunFn });
  const second = openOrReusePullRequest({ repoDir: "/repo", branch: "exp/3", baseBranch: "main", title: "t", body: "b", ghRunFn });

  assert.equal(createCalls, 1);
  assert.deepEqual(first, second);
});

test("mergePullRequest runs gh pr merge <number> --squash --delete-branch", () => {
  const calls: string[][] = [];
  mergePullRequest({
    repoDir: "/repo",
    pullRequestNumber: 42,
    ghRunFn: (_repoDir, args) => {
      calls.push([...args]);
      return "";
    }
  });
  assert.deepEqual(calls, [["pr", "merge", "42", "--squash", "--delete-branch"]]);
});
