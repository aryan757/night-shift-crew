import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { scriptedModel } from "@future-agi/omega-core/testing";

import {
  RESEARCH_DEMO_DISCLAIMER,
  TestSplitAlreadyRunError,
  buildReportHtml,
  buildReportMarkdown,
  buildReporterPromptSummary,
  buildValCurveSvg,
  narrativeToRender,
  parseReporterContent,
  runChampionTestSplitOnce,
  runReporter,
  validateReporterNarrative,
  type ReportData
} from "../../src/agents/reporter.js";

const SAMPLE_DATA: ReportData = {
  shiftStartedAt: "2026-12-20T01:00:00.000Z",
  shiftEndedAt: "2026-12-20T07:30:00.000Z",
  shiftDurationMinutes: 390,
  experiments: [
    {
      experimentId: "exp-1",
      catalogueEntryId: "imgsz",
      targetClusterId: "false_positives",
      rationale: "try a bigger image size",
      outcome: "kept",
      valMap5095: 0.512345,
      prUrl: "https://github.com/o/r/pull/1"
    },
    {
      experimentId: "exp-2",
      catalogueEntryId: "augment_flip",
      targetClusterId: "wrong_class",
      rationale: "try more flip augmentation",
      outcome: "rejected",
      rejectionReason: "reviewer",
      valMap5095: 0.49
    },
    {
      experimentId: "exp-3",
      catalogueEntryId: "train_longer",
      targetClusterId: "benign_80-120_0-1",
      rationale: "train longer",
      outcome: "needs_human",
      rejectionReason: "gate",
      valMap5095: null
    }
  ],
  championExperimentId: "exp-1",
  comparison: {
    baselineTestMap5095: 0.497123,
    baselineTestPerClass: { benign: { map50_95: 0.5 }, malignant: { map50_95: 0.44 } },
    championTestMap5095: 0.52987,
    championTestPerClass: { benign: { map50_95: 0.55 }, malignant: { map50_95: 0.46 } }
  },
  stillMissedImageNames: ["00013.bmp", "00099.bmp"]
};

const NARRATIVE = {
  introNarrative: "The shift ran 3 experiments and found a new champion.",
  honestFailuresNarrative: "One experiment was rejected by the reviewer; another never reached the gate."
};

test("buildReporterPromptSummary includes every real number the Analyst/Planner-style summaries use, as plain text", () => {
  const summary = buildReporterPromptSummary(SAMPLE_DATA);
  assert.ok(summary.includes("exp-1"));
  assert.ok(summary.includes("kept"));
  assert.ok(summary.includes("0.512345"));
  assert.ok(summary.includes("exp-2"));
  assert.ok(summary.includes("reviewer"));
  assert.ok(summary.includes("Champion: exp-1"));
  assert.ok(summary.includes("0.52987"));
  assert.ok(summary.includes("0.497123"));
  assert.ok(summary.includes("Images still missed: 2"));
});

test("validateReporterNarrative accepts a well-formed reply and rejects a malformed one", () => {
  assert.deepEqual(validateReporterNarrative(NARRATIVE), { ok: true, narrative: NARRATIVE });
  assert.equal(validateReporterNarrative({ introNarrative: "only one field" }).ok, false);
  assert.equal(validateReporterNarrative("not an object").ok, false);
});

test("narrativeToRender falls back to a fixed placeholder when the reply was malformed", () => {
  const fallback = narrativeToRender({ ok: false, reason: "malformed_reply" });
  assert.ok(fallback.introNarrative.length > 0);
  assert.ok(fallback.honestFailuresNarrative.length > 0);
});

test("parseReporterContent parses valid JSON and the Reporter can be driven end to end with scriptedModel", async () => {
  const model = scriptedModel({ id: "test-model", turns: [{ content: JSON.stringify(NARRATIVE) }] });
  const result = await runReporter({ model, data: SAMPLE_DATA });
  assert.equal(result.validation.ok, true);
  if (result.validation.ok) {
    assert.deepEqual(result.validation.narrative, NARRATIVE);
  }
  assert.deepEqual(parseReporterContent(result.rawContent), NARRATIVE);
});

test("the Markdown report contains the disclaimer, every experiment's own code-computed numbers, and no fabricated ones", () => {
  const markdown = buildReportMarkdown(SAMPLE_DATA, NARRATIVE);

  assert.ok(markdown.includes(RESEARCH_DEMO_DISCLAIMER));
  assert.ok(markdown.includes("0.5123")); // val score rendered to 4 decimal places, from data, not the model
  assert.ok(markdown.includes("0.4900"));
  assert.ok(markdown.includes("n/a")); // exp-3's null val score
  assert.ok(markdown.includes("0.4971")); // baseline test overall
  assert.ok(markdown.includes("0.5299")); // champion test overall
  assert.ok(markdown.includes("0.5000")); // baseline per-class benign
  assert.ok(markdown.includes("0.4600")); // champion per-class malignant
  assert.ok(markdown.includes("00013.bmp"));
  assert.ok(markdown.includes("00099.bmp"));
  assert.ok(markdown.includes("[link](https://github.com/o/r/pull/1)"));
  assert.ok(markdown.includes(NARRATIVE.introNarrative));
  assert.ok(markdown.includes(NARRATIVE.honestFailuresNarrative));
  assert.ok(markdown.includes("kept (reviewer)") === false); // "kept" outcomes never show a reason
  assert.ok(markdown.includes("rejected (reviewer)"));
  assert.ok(markdown.includes("needs_human (gate)"));

  // No image file reference, only names: the report never embeds or links to a binary image.
  assert.ok(!markdown.includes(".png"));
  assert.ok(!/<img/i.test(markdown));
});

test("the HTML report embeds the same code-computed numbers (no inline image files) and an SVG curve", () => {
  const html = buildReportHtml(SAMPLE_DATA, NARRATIVE);

  assert.ok(html.includes("<svg"));
  assert.ok(html.includes(RESEARCH_DEMO_DISCLAIMER));
  assert.ok(html.includes("0.5123"));
  assert.ok(html.includes("0.4971"));
  assert.ok(html.includes("0.5299"));
  assert.ok(html.includes("00013.bmp"));
  assert.ok(html.includes("00099.bmp"));
  assert.ok(html.includes(NARRATIVE.introNarrative));
  assert.ok(!/<img\b/i.test(html));
  assert.ok(!html.includes(".png") && !html.includes(".jpg"));
});

test("buildValCurveSvg produces a point per evaluated experiment and skips a null (not-yet-evaluated) one", () => {
  const svg = buildValCurveSvg(SAMPLE_DATA.experiments);
  const circleCount = (svg.match(/<circle/g) ?? []).length;
  // exp-1 and exp-2 have a val score; exp-3's is null and contributes no point.
  assert.equal(circleCount, 2);
});

test("buildValCurveSvg on no evaluated experiments renders a placeholder, not an empty/invalid chart", () => {
  const svg = buildValCurveSvg([{ ...SAMPLE_DATA.experiments[0]!, valMap5095: null }]);
  assert.ok(svg.includes("No evaluated experiments"));
});

let dir: string;
let stepStorePath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-reporter-"));
  stepStorePath = join(dir, "setup-baseline-store.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("runChampionTestSplitOnce runs the test split exactly once per night, refusing a second call", () => {
  let calls = 0;
  const first = runChampionTestSplitOnce(stepStorePath, () => {
    calls += 1;
    return { map50_95: 0.52 };
  });
  assert.equal(first.map50_95, 0.52);
  assert.equal(calls, 1);

  assert.throws(
    () => runChampionTestSplitOnce(stepStorePath, () => ({ map50_95: 0.9 })),
    TestSplitAlreadyRunError
  );
  assert.equal(calls, 1); // the second call's runFn never even ran
});
