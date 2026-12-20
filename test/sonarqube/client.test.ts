import assert from "node:assert/strict";
import { test } from "node:test";

import {
  getQualityGateStatus,
  listPullRequestAnalyses,
  waitForPullRequestAnalysis,
  waitForPullRequestQualityGate,
  type FetchFn
} from "../../src/sonarqube/client.js";

function fakeFetch(responses: Record<string, { status: number; body: unknown }>): FetchFn {
  return async (url: string) => {
    const match = Object.entries(responses).find(([pattern]) => url.includes(pattern));
    if (match === undefined) {
      throw new Error(`fakeFetch: no response registered for url ${url}`);
    }
    const [, response] = match;
    return { status: response.status, json: async () => response.body };
  };
}

test("listPullRequestAnalyses returns an empty list when the project has no pull requests", async () => {
  const fetchFn = fakeFetch({ "project_pull_requests/list": { status: 200, body: { pullRequests: [] } } });
  const result = await listPullRequestAnalyses({ baseUrl: "https://sonarcloud.io", projectKey: "p", fetchFn });
  assert.deepEqual(result, []);
});

test("listPullRequestAnalyses parses key, commit.sha and analysisDate from each entry", async () => {
  const fetchFn = fakeFetch({
    "project_pull_requests/list": {
      status: 200,
      body: { pullRequests: [{ key: "5", commit: { sha: "abc123" }, analysisDate: "2026-12-19T00:00:00Z" }] }
    }
  });
  const result = await listPullRequestAnalyses({ baseUrl: "https://sonarcloud.io", projectKey: "p", fetchFn });
  assert.deepEqual(result, [{ key: "5", commitSha: "abc123", analysisDate: "2026-12-19T00:00:00Z" }]);
});

test("listPullRequestAnalyses tolerates a missing commit object", async () => {
  const fetchFn = fakeFetch({
    "project_pull_requests/list": { status: 200, body: { pullRequests: [{ key: "5" }] } }
  });
  const result = await listPullRequestAnalyses({ baseUrl: "https://sonarcloud.io", projectKey: "p", fetchFn });
  assert.deepEqual(result, [{ key: "5", commitSha: undefined, analysisDate: undefined }]);
});

test("getQualityGateStatus maps OK and ERROR through", async () => {
  const okFetch = fakeFetch({
    "qualitygates/project_status": { status: 200, body: { projectStatus: { status: "OK" } } }
  });
  assert.deepEqual(
    await getQualityGateStatus({ baseUrl: "https://sonarcloud.io", projectKey: "p", pullRequestKey: "5", fetchFn: okFetch }),
    { status: "OK", rawStatus: "OK" }
  );

  const errorFetch = fakeFetch({
    "qualitygates/project_status": { status: 200, body: { projectStatus: { status: "ERROR" } } }
  });
  assert.deepEqual(
    await getQualityGateStatus({ baseUrl: "https://sonarcloud.io", projectKey: "p", pullRequestKey: "5", fetchFn: errorFetch }),
    { status: "ERROR", rawStatus: "ERROR" }
  );
});

test("getQualityGateStatus reports unresolved on a 404 (unanalysed or unknown PR), never a pass", async () => {
  const fetchFn = fakeFetch({
    "qualitygates/project_status": { status: 404, body: { errors: [{ msg: "not found" }] } }
  });
  const result = await getQualityGateStatus({ baseUrl: "https://sonarcloud.io", projectKey: "p", pullRequestKey: "999", fetchFn });
  assert.equal(result.status, "unresolved");
});

test("getQualityGateStatus reports unresolved on a missing or NONE status field", async () => {
  const noneFetch = fakeFetch({
    "qualitygates/project_status": { status: 200, body: { projectStatus: { status: "NONE" } } }
  });
  assert.equal(
    (await getQualityGateStatus({ baseUrl: "https://sonarcloud.io", projectKey: "p", pullRequestKey: "5", fetchFn: noneFetch })).status,
    "unresolved"
  );

  const missingFetch = fakeFetch({ "qualitygates/project_status": { status: 200, body: {} } });
  assert.equal(
    (await getQualityGateStatus({ baseUrl: "https://sonarcloud.io", projectKey: "p", pullRequestKey: "5", fetchFn: missingFetch })).status,
    "unresolved"
  );
});

test("waitForPullRequestAnalysis finds a match on the exact commit sha and stops polling", async () => {
  let callCount = 0;
  const fetchFn: FetchFn = async () => {
    callCount += 1;
    return {
      status: 200,
      json: async () => ({ pullRequests: [{ key: "5", commit: { sha: "abc123" } }] })
    };
  };
  const result = await waitForPullRequestAnalysis({
    baseUrl: "https://sonarcloud.io",
    projectKey: "p",
    pullRequestKey: "5",
    commitSha: "abc123",
    fetchFn,
    sleepFn: async () => {}
  });
  assert.equal(result.analysed, true);
  assert.equal(result.attempts, 1);
  assert.equal(callCount, 1);
});

test("waitForPullRequestAnalysis never matches an older commit sha for the same PR, and keeps polling", async () => {
  let callCount = 0;
  const fetchFn: FetchFn = async () => {
    callCount += 1;
    const sha = callCount < 3 ? "old-commit" : "new-commit";
    return { status: 200, json: async () => ({ pullRequests: [{ key: "5", commit: { sha } }] }) };
  };
  const result = await waitForPullRequestAnalysis({
    baseUrl: "https://sonarcloud.io",
    projectKey: "p",
    pullRequestKey: "5",
    commitSha: "new-commit",
    maxAttempts: 5,
    fetchFn,
    sleepFn: async () => {}
  });
  assert.equal(result.analysed, true);
  assert.equal(result.attempts, 3);
});

test("waitForPullRequestAnalysis gives up after maxAttempts without ever reading the gate as a pass", async () => {
  const fetchFn: FetchFn = async () => ({ status: 200, json: async () => ({ pullRequests: [] }) });
  const result = await waitForPullRequestAnalysis({
    baseUrl: "https://sonarcloud.io",
    projectKey: "p",
    pullRequestKey: "5",
    commitSha: "abc123",
    maxAttempts: 3,
    fetchFn,
    sleepFn: async () => {}
  });
  assert.equal(result.analysed, false);
  assert.equal(result.attempts, 3);
});

test("waitForPullRequestQualityGate returns unresolved when the commit is never analysed, costing no attempt (just a status)", async () => {
  const fetchFn: FetchFn = async () => ({ status: 200, json: async () => ({ pullRequests: [] }) });
  const result = await waitForPullRequestQualityGate({
    baseUrl: "https://sonarcloud.io",
    projectKey: "p",
    pullRequestKey: "5",
    commitSha: "abc123",
    maxAttempts: 2,
    fetchFn,
    sleepFn: async () => {}
  });
  assert.equal(result.status, "unresolved");
});

test("waitForPullRequestQualityGate reads the gate only after the exact commit is analysed", async () => {
  let listCalls = 0;
  const fetchFn: FetchFn = async (url: string) => {
    if (url.includes("project_pull_requests/list")) {
      listCalls += 1;
      return { status: 200, json: async () => ({ pullRequests: [{ key: "5", commit: { sha: "abc123" } }] }) };
    }
    return { status: 200, json: async () => ({ projectStatus: { status: "OK" } }) };
  };
  const result = await waitForPullRequestQualityGate({
    baseUrl: "https://sonarcloud.io",
    projectKey: "p",
    pullRequestKey: "5",
    commitSha: "abc123",
    fetchFn,
    sleepFn: async () => {}
  });
  assert.equal(result.status, "OK");
  assert.equal(listCalls, 1);
});
