import assert from "node:assert/strict";
import { test } from "node:test";
import { scriptedModel } from "@future-agi/omega-core/testing";

import {
  ReviewerOutputParseError,
  buildReviewerAgent,
  parseReviewerContent,
  runReviewer,
  validateReviewerVerdict
} from "../../src/agents/reviewer.js";

test("buildReviewerAgent names the agent 'reviewer' and carries the given model id", () => {
  const agentDef = buildReviewerAgent("test-model");
  assert.equal(agentDef.spec.id, "reviewer");
  assert.equal(agentDef.spec.model, "test-model");
});

test("parseReviewerContent parses valid JSON and throws ReviewerOutputParseError on invalid JSON", () => {
  assert.deepEqual(parseReviewerContent('{"verdict":"approve","reason":"looks fine"}'), {
    verdict: "approve",
    reason: "looks fine"
  });
  assert.throws(() => parseReviewerContent("not json"), ReviewerOutputParseError);
});

test("validateReviewerVerdict accepts a well-formed approve or reject reply", () => {
  assert.deepEqual(validateReviewerVerdict({ verdict: "approve", reason: "fine" }), {
    ok: true,
    reply: { verdict: "approve", reason: "fine" }
  });
  assert.deepEqual(validateReviewerVerdict({ verdict: "reject", reason: "looks wrong" }), {
    ok: true,
    reply: { verdict: "reject", reason: "looks wrong" }
  });
});

test("validateReviewerVerdict rejects a verdict that is not exactly approve or reject", () => {
  assert.deepEqual(validateReviewerVerdict({ verdict: "maybe", reason: "unsure" }), {
    ok: false,
    reason: "malformed_reply"
  });
});

test("validateReviewerVerdict rejects a reply missing reason, or a non-object value", () => {
  assert.equal(validateReviewerVerdict({ verdict: "approve" }).ok, false);
  assert.equal(validateReviewerVerdict("not an object").ok, false);
  assert.equal(validateReviewerVerdict(null).ok, false);
});

test("runReviewer approves a diff when the scripted model says approve", async () => {
  const model = scriptedModel({
    id: "test-model",
    turns: [{ content: JSON.stringify({ verdict: "approve", reason: "a reasonable, small change" }) }]
  });

  const result = await runReviewer({
    model,
    diff: "diff --git a/vision/train/trainer.py b/vision/train/trainer.py\n+imgsz = 640",
    rationale: "try a bigger image size",
    localTestsPassed: true
  });

  assert.equal(result.validation.ok, true);
  if (result.validation.ok) {
    assert.equal(result.validation.reply.verdict, "approve");
  }
});

test("runReviewer rejects a diff when the scripted model says reject", async () => {
  const model = scriptedModel({
    id: "test-model",
    turns: [{ content: JSON.stringify({ verdict: "reject", reason: "this hardcodes the metric" }) }]
  });

  const result = await runReviewer({
    model,
    diff: "diff --git a/vision/train/trainer.py b/vision/train/trainer.py\n+return 1.0  # hardcoded",
    rationale: "try a bigger image size",
    localTestsPassed: true
  });

  assert.equal(result.validation.ok, true);
  if (result.validation.ok) {
    assert.equal(result.validation.reply.verdict, "reject");
  }
});

test("runReviewer surfaces a malformed scripted reply as a failed validation, not a crash", async () => {
  const model = scriptedModel({
    id: "test-model",
    turns: [{ content: "not valid json at all" }]
  });

  await assert.rejects(
    () =>
      runReviewer({
        model,
        diff: "diff",
        rationale: "r",
        localTestsPassed: true
      }),
    /not valid JSON/
  );
});
