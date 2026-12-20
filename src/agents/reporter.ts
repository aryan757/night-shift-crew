/**
 * The Reporter (docs/PLAN.md Milestone 9): a real Omega agent (on `OMEGA_MODEL`) writes only the
 * narrative paragraphs; every number, table, list and link in the rendered report comes from code
 * (`buildReportMarkdown`/`buildReportHtml`), never from the model. The test split runs exactly once
 * per night (`runChampionTestSplitOnce`, enforced in code), and the champion's test score is always
 * compared against the STORED baseline in `champion.json`, never a freshly computed one.
 */

import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agent,
  agentStep,
  defineWorkflow,
  inputStep,
  jsonObjectOutput,
  outputStep
} from "@future-agi/omega-core";
import type { ModelProvider, OmegaAgent } from "@future-agi/omega-core";

import {
  isStepDone as isStepDoneRaw,
  markStepDone as markStepDoneRaw,
  recordAttempt as recordAttemptRaw
} from "../checkpoint/experiment-store.js";

export const NIGHT_REPORT_ID = "night-report";
export const TEST_SPLIT_STEP = "test_split";

/** One experiment's row in the report. */
export interface ReportExperimentEntry {
  readonly experimentId: string;
  readonly catalogueEntryId: string;
  readonly targetClusterId: string;
  readonly rationale: string;
  readonly outcome: "kept" | "rejected" | "needs_human";
  /** Why a rejected/needs_human experiment ended that way; absent for "kept". */
  readonly rejectionReason?: "tests" | "reviewer" | "allowlist" | "judge" | "gate" | "fallback_no_tirion" | "fixer" | "no_proposal" | "error";
  readonly valMap5095: number | null;
  readonly prUrl?: string;
  readonly note?: string;
}

export interface ChampionVsBaseline {
  readonly baselineTestMap5095: number;
  readonly baselineTestPerClass: Readonly<Record<string, { readonly map50_95: number | null }>>;
  readonly championTestMap5095: number;
  readonly championTestPerClass: Readonly<Record<string, { readonly map50_95: number | null }>>;
}

export interface ReportData {
  readonly shiftStartedAt: string;
  readonly shiftEndedAt: string;
  readonly shiftDurationMinutes: number;
  readonly experiments: readonly ReportExperimentEntry[];
  readonly championExperimentId: string | null;
  readonly comparison: ChampionVsBaseline | null;
  readonly stillMissedImageNames: readonly string[];
}

export const RESEARCH_DEMO_DISCLAIMER =
  "Research demo only, not a medical device. Nothing in this report is a diagnosis or a clinical recommendation.";

export class TestSplitAlreadyRunError extends Error {}

/** Runs the night's ONE test-split evaluation for the champion, refusing a second call against the
 * same `stepStorePath` within the same night. `runFn` does the real (or, in a test, fake)
 * evaluation; this function's only job is the once-per-night guard. */
export function runChampionTestSplitOnce<T>(stepStorePath: string, runFn: () => T): T {
  if (isStepDoneStore(stepStorePath)) {
    throw new TestSplitAlreadyRunError(
      "The test split has already run once tonight; refusing to run it again."
    );
  }
  recordAttemptStore(stepStorePath);
  const result = runFn();
  markStepDoneStore(stepStorePath);
  return result;
}

function isStepDoneStore(path: string): boolean {
  return isStepDoneRaw(path, NIGHT_REPORT_ID, TEST_SPLIT_STEP);
}
function recordAttemptStore(path: string): void {
  recordAttemptRaw(path, NIGHT_REPORT_ID, TEST_SPLIT_STEP);
}
function markStepDoneStore(path: string): void {
  markStepDoneRaw(path, NIGHT_REPORT_ID, TEST_SPLIT_STEP);
}

export interface ReporterNarrative {
  readonly introNarrative: string;
  readonly honestFailuresNarrative: string;
}

export const REPORTER_INSTRUCTIONS =
  "You are the Reporter for an overnight model-improvement crew, writing a morning report for a " +
  "human to read. You are given a plain-text summary of the night's experiments and results. " +
  "Write only two short paragraphs of plain prose: an introduction (2-4 sentences) summarizing " +
  "what happened, and an honest-failures paragraph (2-4 sentences) describing what did not work " +
  "or is still uncertain, in plain language. Do not invent any number, score, image name, or PR " +
  "link that was not given to you; every number in the final report comes from code, not from you.";

export const reporterOutput = jsonObjectOutput<ReporterNarrative>(
  {
    introNarrative: { type: "string", maxLength: 2000 },
    honestFailuresNarrative: { type: "string", maxLength: 2000 }
  },
  { required: ["introNarrative", "honestFailuresNarrative"], parse: (json) => json as unknown as ReporterNarrative }
);

export function buildReporterAgent(model: string): OmegaAgent {
  return agent({
    id: "reporter",
    name: "Reporter",
    instructions: REPORTER_INSTRUCTIONS,
    model,
    tools: [],
    output: reporterOutput
  });
}

export class ReporterOutputParseError extends Error {
  constructor(public readonly rawContent: string, cause: unknown) {
    super(`Reporter reply was not valid JSON: ${String(cause)}`);
    this.name = "ReporterOutputParseError";
  }
}

export function parseReporterContent(content: string): unknown {
  try {
    return JSON.parse(content);
  } catch (error) {
    throw new ReporterOutputParseError(content, error);
  }
}

export type ReporterValidationResult =
  | { readonly ok: true; readonly narrative: ReporterNarrative }
  | { readonly ok: false; readonly reason: "malformed_reply" };

/** Validates a parsed Reporter reply: both narrative fields must be strings. A reply failing this
 * check is the caller's own problem to handle (e.g. fall back to a fixed placeholder paragraph);
 * this function only reports whether the reply was well-formed, exactly like
 * `agents/reviewer.ts`'s `validateReviewerVerdict`. */
export function validateReporterNarrative(parsed: unknown): ReporterValidationResult {
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, reason: "malformed_reply" };
  }
  const record = parsed as Record<string, unknown>;
  if (typeof record.introNarrative !== "string" || typeof record.honestFailuresNarrative !== "string") {
    return { ok: false, reason: "malformed_reply" };
  }
  return {
    ok: true,
    narrative: { introNarrative: record.introNarrative, honestFailuresNarrative: record.honestFailuresNarrative }
  };
}

/** Builds the plain-text summary shown to the Reporter agent -- the only input the model sees;
 * every number here is also what the rendered report itself uses. */
export function buildReporterPromptSummary(data: ReportData): string {
  const lines: string[] = [];
  lines.push(`Shift: ${data.shiftStartedAt} to ${data.shiftEndedAt} (${data.shiftDurationMinutes} minutes).`);
  lines.push(`Experiments tried: ${data.experiments.length}.`);
  for (const experiment of data.experiments) {
    const scoreText = experiment.valMap5095 === null ? "no val score" : `val mAP50-95 ${experiment.valMap5095}`;
    const reasonText = experiment.rejectionReason ? ` (${experiment.rejectionReason})` : "";
    lines.push(`- ${experiment.experimentId}: ${experiment.outcome}${reasonText}, ${scoreText}.`);
  }
  if (data.championExperimentId) {
    lines.push(`Champion: ${data.championExperimentId}.`);
  } else {
    lines.push("No champion changed hands tonight.");
  }
  if (data.comparison) {
    lines.push(
      `Champion test mAP50-95 ${data.comparison.championTestMap5095} vs baseline ${data.comparison.baselineTestMap5095}.`
    );
  }
  lines.push(`Images still missed: ${data.stillMissedImageNames.length}.`);
  return lines.join("\n");
}

export const REPORTER_WORKFLOW_ID = "reporter-workflow";

export interface RunReporterOptions {
  readonly model: ModelProvider;
  readonly data: ReportData;
}

export interface RunReporterResult {
  readonly rawContent: string;
  readonly validation: ReporterValidationResult;
}

/** Runs the Reporter agent once on a plain-text summary of `options.data` and validates its reply
 * in code. */
export async function runReporter(options: RunReporterOptions): Promise<RunReporterResult> {
  const reporterAgent = buildReporterAgent(options.model.id);

  const workflow = defineWorkflow({
    id: REPORTER_WORKFLOW_ID,
    name: "Reporter",
    steps: [
      inputStep(),
      agentStep("reporter", reporterAgent, { input: "{{input.summary}}" }),
      outputStep("final", { inputFrom: "nodes.reporter.content" })
    ]
  }).workflow;

  const runtime = new OmegaRuntime({
    tools: new ToolRegistry(),
    providers: new ProviderRegistry().register(options.model)
  });
  const runner = new AgentWorkflowRunner({ runtime, agents: [reporterAgent.spec] });

  const run = await runner.run(workflow, { input: { summary: buildReporterPromptSummary(options.data) } });
  if (run.status !== "succeeded") {
    throw new Error(`Reporter workflow did not succeed: ${run.status}`);
  }

  const reporterStep = run.steps.find((step) => step.nodeId === "reporter");
  const output = reporterStep?.output;
  const rawContent =
    typeof output === "string"
      ? output
      : typeof output === "object" &&
          output !== null &&
          "content" in output &&
          typeof (output as { content: unknown }).content === "string"
        ? (output as { content: string }).content
        : (() => {
            throw new Error("Reporter agent step output was not text content");
          })();

  return { rawContent, validation: validateReporterNarrative(parseReporterContent(rawContent)) };
}

const FALLBACK_NARRATIVE: ReporterNarrative = {
  introNarrative: "A night shift ran; see the experiment table below for what happened.",
  honestFailuresNarrative: "The narrative summary could not be generated this time; see the raw data below."
};

/** The narrative to render: the validated model reply, or a fixed placeholder when the reply was
 * malformed -- the report is never blocked on the model producing well-formed prose. */
export function narrativeToRender(validation: ReporterValidationResult): ReporterNarrative {
  return validation.ok ? validation.narrative : FALLBACK_NARRATIVE;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatScore(value: number | null): string {
  return value === null ? "n/a" : value.toFixed(4);
}

function outcomeReasonLabel(experiment: ReportExperimentEntry): string {
  if (experiment.outcome === "kept") return "kept";
  const reason = experiment.rejectionReason ?? "unknown";
  return `${experiment.outcome} (${reason})`;
}

/** Renders `data` and `narrative` as the Markdown report (`runs/<night>/report.md`). Every number,
 * image name and link comes straight from `data`; `narrative`'s two fields are the only prose. */
export function buildReportMarkdown(data: ReportData, narrative: ReporterNarrative): string {
  const lines: string[] = [];
  lines.push("# Night-Shift Vision Lab — Morning Report");
  lines.push("");
  lines.push(`> ${RESEARCH_DEMO_DISCLAIMER}`);
  lines.push("");
  lines.push(
    `Shift: ${data.shiftStartedAt} to ${data.shiftEndedAt} (${data.shiftDurationMinutes} minutes).`
  );
  lines.push("");
  lines.push(narrative.introNarrative);
  lines.push("");
  lines.push("## Experiments");
  lines.push("");
  lines.push("| Experiment | Catalogue entry | Cluster | Outcome | Val mAP50-95 | PR |");
  lines.push("| --- | --- | --- | --- | --- | --- |");
  for (const experiment of data.experiments) {
    const prCell = experiment.prUrl ? `[link](${experiment.prUrl})` : "—";
    lines.push(
      `| ${experiment.experimentId} | ${experiment.catalogueEntryId} | ${experiment.targetClusterId} | ` +
        `${outcomeReasonLabel(experiment)} | ${formatScore(experiment.valMap5095)} | ${prCell} |`
    );
  }
  lines.push("");
  lines.push("## Val mAP50-95 curve");
  lines.push("");
  lines.push("| Experiment | Val mAP50-95 |");
  lines.push("| --- | --- |");
  for (const experiment of data.experiments) {
    lines.push(`| ${experiment.experimentId} | ${formatScore(experiment.valMap5095)} |`);
  }
  lines.push("");
  lines.push("## Champion vs. baseline (test split)");
  lines.push("");
  if (data.championExperimentId === null || data.comparison === null) {
    lines.push("No champion changed hands tonight; the baseline remains the best known model.");
  } else {
    const comparison = data.comparison;
    lines.push(`Champion: **${data.championExperimentId}**.`);
    lines.push("");
    lines.push("| | Baseline | Champion |");
    lines.push("| --- | --- | --- |");
    lines.push(`| Overall mAP50-95 | ${formatScore(comparison.baselineTestMap5095)} | ${formatScore(comparison.championTestMap5095)} |`);
    const classNames = new Set([
      ...Object.keys(comparison.baselineTestPerClass),
      ...Object.keys(comparison.championTestPerClass)
    ]);
    for (const className of [...classNames].sort((a, b) => a.localeCompare(b))) {
      const baselineValue = comparison.baselineTestPerClass[className]?.map50_95 ?? null;
      const championValue = comparison.championTestPerClass[className]?.map50_95 ?? null;
      lines.push(`| ${className} mAP50-95 | ${formatScore(baselineValue)} | ${formatScore(championValue)} |`);
    }
  }
  lines.push("");
  lines.push("## Images still missed");
  lines.push("");
  if (data.stillMissedImageNames.length === 0) {
    lines.push("None recorded.");
  } else {
    for (const imageName of data.stillMissedImageNames) {
      lines.push(`- ${imageName}`);
    }
  }
  lines.push("");
  lines.push("## Honest failures");
  lines.push("");
  lines.push(narrative.honestFailuresNarrative);
  lines.push("");
  return lines.join("\n");
}

/** A minimal inline SVG line chart of val mAP50-95 across experiments, for the HTML report. */
export function buildValCurveSvg(experiments: readonly ReportExperimentEntry[]): string {
  const width = 600;
  const height = 220;
  const padding = 32;
  const points = experiments
    .map((experiment, index) => ({ index, label: experiment.experimentId, value: experiment.valMap5095 }))
    .filter((point): point is { index: number; label: string; value: number } => point.value !== null);

  if (points.length === 0) {
    return `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg"><text x="${padding}" y="${padding}">No evaluated experiments yet.</text></svg>`;
  }

  const values = points.map((point) => point.value);
  const minValue = Math.min(...values);
  const maxValue = Math.max(...values);
  const range = maxValue - minValue || 1;
  const innerWidth = width - 2 * padding;
  const innerHeight = height - 2 * padding;
  const stepX = points.length > 1 ? innerWidth / (points.length - 1) : 0;

  const coords = points.map((point, order) => {
    const x = padding + order * stepX;
    const y = height - padding - ((point.value - minValue) / range) * innerHeight;
    return { x, y, label: point.label, value: point.value };
  });

  const polyline = coords.map((coord) => `${coord.x.toFixed(1)},${coord.y.toFixed(1)}`).join(" ");
  const dots = coords
    .map(
      (coord) =>
        `<circle cx="${coord.x.toFixed(1)}" cy="${coord.y.toFixed(1)}" r="3" fill="#2563eb">` +
        `<title>${escapeHtml(coord.label)}: ${coord.value}</title></circle>`
    )
    .join("");

  return (
    `<svg width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg">` +
    `<polyline fill="none" stroke="#2563eb" stroke-width="2" points="${polyline}" />${dots}</svg>`
  );
}

/** Renders `data` and `narrative` as the HTML report (`runs/<night>/report.html`), reusing the
 * same formatting helpers as the Markdown render so the two never disagree on a number. */
export function buildReportHtml(data: ReportData, narrative: ReporterNarrative): string {
  const experimentRows = data.experiments
    .map((experiment) => {
      const prCell = experiment.prUrl
        ? `<a href="${escapeHtml(experiment.prUrl)}">PR</a>`
        : "&mdash;";
      return (
        "<tr>" +
        `<td>${escapeHtml(experiment.experimentId)}</td>` +
        `<td>${escapeHtml(experiment.catalogueEntryId)}</td>` +
        `<td>${escapeHtml(experiment.targetClusterId)}</td>` +
        `<td>${escapeHtml(outcomeReasonLabel(experiment))}</td>` +
        `<td>${formatScore(experiment.valMap5095)}</td>` +
        `<td>${prCell}</td>` +
        "</tr>"
      );
    })
    .join("");

  const missedImagesList =
    data.stillMissedImageNames.length === 0
      ? "<p>None recorded.</p>"
      : `<ul>${data.stillMissedImageNames.map((name) => `<li>${escapeHtml(name)}</li>`).join("")}</ul>`;

  let comparisonSection: string;
  if (data.championExperimentId === null || data.comparison === null) {
    comparisonSection = "<p>No champion changed hands tonight; the baseline remains the best known model.</p>";
  } else {
    const comparison = data.comparison;
    const classNames = new Set([
      ...Object.keys(comparison.baselineTestPerClass),
      ...Object.keys(comparison.championTestPerClass)
    ]);
    const classRows = [...classNames]
      .sort((a, b) => a.localeCompare(b))
      .map((className) => {
        const baselineValue = comparison.baselineTestPerClass[className]?.map50_95 ?? null;
        const championValue = comparison.championTestPerClass[className]?.map50_95 ?? null;
        return `<tr><td>${escapeHtml(className)} mAP50-95</td><td>${formatScore(baselineValue)}</td><td>${formatScore(championValue)}</td></tr>`;
      })
      .join("");
    comparisonSection =
      `<p>Champion: <strong>${escapeHtml(data.championExperimentId)}</strong></p>` +
      "<table><tr><th></th><th>Baseline</th><th>Champion</th></tr>" +
      `<tr><td>Overall mAP50-95</td><td>${formatScore(comparison.baselineTestMap5095)}</td><td>${formatScore(comparison.championTestMap5095)}</td></tr>` +
      `${classRows}</table>`;
  }

  return (
    "<!doctype html><html><head><meta charset=\"utf-8\"><title>Night-Shift Vision Lab — Morning Report</title></head><body>" +
    "<h1>Night-Shift Vision Lab — Morning Report</h1>" +
    `<p><em>${escapeHtml(RESEARCH_DEMO_DISCLAIMER)}</em></p>` +
    `<p>Shift: ${escapeHtml(data.shiftStartedAt)} to ${escapeHtml(data.shiftEndedAt)} (${data.shiftDurationMinutes} minutes).</p>` +
    `<p>${escapeHtml(narrative.introNarrative)}</p>` +
    "<h2>Experiments</h2>" +
    "<table><tr><th>Experiment</th><th>Catalogue entry</th><th>Cluster</th><th>Outcome</th><th>Val mAP50-95</th><th>PR</th></tr>" +
    `${experimentRows}</table>` +
    "<h2>Val mAP50-95 curve</h2>" +
    buildValCurveSvg(data.experiments) +
    "<h2>Champion vs. baseline (test split)</h2>" +
    comparisonSection +
    "<h2>Images still missed</h2>" +
    missedImagesList +
    "<h2>Honest failures</h2>" +
    `<p>${escapeHtml(narrative.honestFailuresNarrative)}</p>` +
    "</body></html>"
  );
}
