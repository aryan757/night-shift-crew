/**
 * The night's timestamped step log: `runs/<night>/shift.log` (docs/PLAN.md Milestone 10, item 2).
 * One ISO-timestamped line per call, append-only (`fs.appendFileSync`, never overwritten, so a
 * restart after a kill keeps the earlier lines on disk), plus a clear "shift started"/"shift ended
 * after Xh Ym" line and a heartbeat line roughly every 5 minutes. `runs/` itself is git-ignored by
 * this project's own convention (see docs/PLAN.md's "Durability" constraint) and is never written
 * to git by anything in this module.
 *
 * Secrets never reach this log: `redactSecrets` strips the value of any environment variable whose
 * name looks like a credential (case-insensitively containing "token", "key", "secret" or
 * "password") out of a message before it is written, so even a message built from an object that
 * happens to carry one of those values never prints it verbatim.
 */

import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** Names of environment variables never logged, in full, to `shift.log`. */
function isLikelySecretEnvName(name: string): boolean {
  const lower = name.toLowerCase();
  return lower.includes("token") || lower.includes("key") || lower.includes("secret") || lower.includes("password");
}

/** Replaces the exact value of every environment variable whose name looks like a credential
 * (see `isLikelySecretEnvName`) with `[REDACTED]`, wherever that value appears in `message`. Only
 * variables actually set to a non-empty value are checked, and only an exact substring match is
 * redacted, so this never corrupts a message that happens to need similar-looking text. */
export function redactSecrets(message: string, env: NodeJS.ProcessEnv = process.env): string {
  let redacted = message;
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value === "") continue;
    if (!isLikelySecretEnvName(name)) continue;
    if (redacted.includes(value)) {
      redacted = redacted.split(value).join("[REDACTED]");
    }
  }
  return redacted;
}

function nowIso(): string {
  return new Date().toISOString();
}

/** Appends one ISO-timestamped, secret-redacted line to `logPath`, creating its directory if
 * needed. The line has the shape `<iso-timestamp> <message>`. */
export function appendLogLine(logPath: string, message: string, now: () => string = nowIso): void {
  mkdirSync(dirname(logPath), { recursive: true });
  const line = `${now()} ${redactSecrets(message)}\n`;
  appendFileSync(logPath, line);
}

/** Logs the shift's own start line. Called once per shift (not once per round): a restart after a
 * kill resuming the SAME shift should not log a second "shift started" line for it; callers decide
 * that by only calling this when `initShiftState` actually created a fresh state. */
export function logShiftStarted(logPath: string, shiftStartedAt: string, now: () => string = nowIso): void {
  appendLogLine(logPath, `shift started at ${shiftStartedAt}`, now);
}

/** Formats a duration in milliseconds as "Xh Ym", rounding down to the nearest whole minute. */
export function formatDurationHoursMinutes(durationMs: number): string {
  const totalMinutes = Math.max(0, Math.floor(durationMs / 60_000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return `${hours}h ${minutes}m`;
}

/** Logs the shift's own end line: "shift ended after Xh Ym", computed from `shiftStartedAt` to
 * `endedAt` (both ISO timestamps). */
export function logShiftEnded(
  logPath: string,
  shiftStartedAt: string,
  endedAt: string,
  now: () => string = nowIso
): void {
  const durationMs = Date.parse(endedAt) - Date.parse(shiftStartedAt);
  appendLogLine(logPath, `shift ended after ${formatDurationHoursMinutes(durationMs)}`, now);
}

/** Logs one orchestration step (e.g. "experiment exp-1: evaluator starting"). */
export function logStep(logPath: string, message: string, now: () => string = nowIso): void {
  appendLogLine(logPath, message, now);
}

/** Logs one heartbeat line, identical in shape to any other step line but always recognizable by
 * this fixed prefix, so a test (or a human at 3am) can grep for it. */
export function logHeartbeat(logPath: string, now: () => string = nowIso): void {
  appendLogLine(logPath, "heartbeat", now);
}

export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;

export interface HeartbeatHandle {
  readonly stop: () => void;
}

/** Starts a heartbeat timer that calls `logHeartbeat(logPath)` every `intervalMs` (default 5
 * minutes), independent of whatever the main orchestration loop is doing -- including an idle wait
 * or a backoff sleep, since this is a plain `setInterval`, not something the main loop has to pump
 * itself. `timer.unref()` so a lingering heartbeat never by itself keeps the Node process alive past
 * its own natural exit. Returns a handle whose `stop()` clears the interval; callers must call it
 * once the shift ends. */
export function startHeartbeat(
  logPath: string,
  intervalMs: number = HEARTBEAT_INTERVAL_MS,
  now: () => string = nowIso
): HeartbeatHandle {
  const timer = setInterval(() => logHeartbeat(logPath, now), intervalMs);
  timer.unref();
  return { stop: () => clearInterval(timer) };
}
