import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  appendLogLine,
  formatDurationHoursMinutes,
  logHeartbeat,
  logShiftEnded,
  logShiftStarted,
  logStep,
  redactSecrets,
  startHeartbeat
} from "../../src/shift/log.js";

let dir: string;
let logPath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-shift-log-"));
  logPath = join(dir, "shift.log");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("appendLogLine writes one ISO-timestamped line, creating the directory", () => {
  const nestedPath = join(dir, "runs", "2026-12-20", "shift.log");
  appendLogLine(nestedPath, "hello", () => "2026-12-20T01:02:03.000Z");
  const content = readFileSync(nestedPath, "utf8");
  assert.equal(content, "2026-12-20T01:02:03.000Z hello\n");
});

test("appendLogLine appends, never overwrites, across multiple calls", () => {
  appendLogLine(logPath, "first", () => "2026-12-20T01:00:00.000Z");
  appendLogLine(logPath, "second", () => "2026-12-20T01:00:01.000Z");
  const lines = readFileSync(logPath, "utf8").trim().split("\n");
  assert.deepEqual(lines, ["2026-12-20T01:00:00.000Z first", "2026-12-20T01:00:01.000Z second"]);
});

test("redactSecrets strips a credential-named env var's value out of a message", () => {
  const env = { OMEGA_API_KEY: "sk-super-secret-value", OTHER: "fine" };
  const message = redactSecrets(`calling with key sk-super-secret-value and OTHER=fine`, env);
  assert.equal(message, "calling with key [REDACTED] and OTHER=fine");
});

test("redactSecrets leaves a message with no secret-shaped env values unchanged", () => {
  const env = { OMEGA_API_KEY: "sk-super-secret-value" };
  const message = redactSecrets("nothing secret here", env);
  assert.equal(message, "nothing secret here");
});

test("logStep and logHeartbeat write identifiable, timestamped lines", () => {
  logStep(logPath, "experiment exp-1: evaluator starting", () => "2026-12-20T01:00:00.000Z");
  logHeartbeat(logPath, () => "2026-12-20T01:05:00.000Z");
  const lines = readFileSync(logPath, "utf8").trim().split("\n");
  assert.equal(lines[0], "2026-12-20T01:00:00.000Z experiment exp-1: evaluator starting");
  assert.equal(lines[1], "2026-12-20T01:05:00.000Z heartbeat");
});

test("formatDurationHoursMinutes rounds down to the nearest whole minute", () => {
  assert.equal(formatDurationHoursMinutes(0), "0h 0m");
  assert.equal(formatDurationHoursMinutes(59_000), "0h 0m");
  assert.equal(formatDurationHoursMinutes(60_000), "0h 1m");
  assert.equal(formatDurationHoursMinutes(6.5 * 60 * 60 * 1000), "6h 30m");
  assert.equal(formatDurationHoursMinutes(-5000), "0h 0m");
});

test("logShiftStarted and logShiftEnded write the expected start/end lines", () => {
  logShiftStarted(logPath, "2026-12-20T00:00:00.000Z", () => "2026-12-20T00:00:00.000Z");
  logShiftEnded(logPath, "2026-12-20T00:00:00.000Z", "2026-12-20T06:30:00.000Z", () => "2026-12-20T06:30:00.000Z");
  const lines = readFileSync(logPath, "utf8").trim().split("\n");
  assert.equal(lines[0], "2026-12-20T00:00:00.000Z shift started at 2026-12-20T00:00:00.000Z");
  assert.equal(lines[1], "2026-12-20T06:30:00.000Z shift ended after 6h 30m");
});

test("startHeartbeat logs a heartbeat line on each interval tick and stops cleanly", async () => {
  const handle = startHeartbeat(logPath, 10, () => "2026-12-20T01:00:00.000Z");
  await new Promise((resolve) => setTimeout(resolve, 55));
  handle.stop();
  const content = readFileSync(logPath, "utf8");
  const heartbeatCount = content.split("\n").filter((line) => line.endsWith("heartbeat")).length;
  assert.ok(heartbeatCount >= 2, `expected at least 2 heartbeats, got ${heartbeatCount}`);
  const countAfterStop = content.length;
  await new Promise((resolve) => setTimeout(resolve, 30));
  const contentAfterWait = readFileSync(logPath, "utf8");
  assert.equal(contentAfterWait.length, countAfterStop, "no more heartbeats should be logged after stop()");
});
