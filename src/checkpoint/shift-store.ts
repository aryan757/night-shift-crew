/**
 * Persists the shift's own state: when the shift started, how many rounds it
 * has completed, and the current "night champion" record. A kill-and-restart
 * reads this file back instead of starting a new shift: see `initShiftState`.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface NightChampion {
  readonly experimentId: string;
  readonly score: number;
  readonly mergedAt: string;
  /** The winning model's checkpoint path, read back by the Evaluator (to assess the current
   * champion before proposing a new experiment) and the Reporter (for the night's final
   * comparison) -- see docs/PLAN.md's "the night champion lives in the shift's persisted run
   * state, separate from champion.json". Optional only so an older persisted shift-state file
   * without it still parses; every night champion this project itself records sets it. */
  readonly modelPath?: string;
}

export interface ShiftState {
  readonly shiftStartedAt: string;
  readonly roundNumber: number;
  readonly nightChampion: NightChampion | null;
}

function writeShiftStateAtomic(path: string, state: ShiftState): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmpPath = `${path}.tmp`;
  writeFileSync(tmpPath, JSON.stringify(state, null, 2));
  renameSync(tmpPath, path);
}

/** Reads the shift state file, or `null` when it does not exist yet. */
export function readShiftState(path: string): ShiftState | null {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8")) as ShiftState;
}

/** Overwrites the shift state file. Writes to a temp file and renames it, so a kill mid-write
 * leaves the previous state intact. */
export function writeShiftState(path: string, state: ShiftState): void {
  writeShiftStateAtomic(path, state);
}

/**
 * Reads the existing shift state, or creates and persists a fresh one (round 0, no champion) when
 * none exists yet. A restart after a kill therefore continues the same shift (the same
 * `shiftStartedAt` and `roundNumber`) instead of starting a new one, because this only creates a
 * state when the file is genuinely absent.
 */
export function initShiftState(
  path: string,
  now: () => string = () => new Date().toISOString()
): ShiftState {
  const existing = readShiftState(path);
  if (existing) return existing;
  const fresh: ShiftState = { shiftStartedAt: now(), roundNumber: 0, nightChampion: null };
  writeShiftStateAtomic(path, fresh);
  return fresh;
}

/** Advances the round counter by one, keeping `shiftStartedAt` and `nightChampion` unchanged. */
export function recordRoundCompleted(path: string): ShiftState {
  const state = readShiftState(path);
  if (state === null) {
    throw new Error(`No shift state at ${path} to advance; call initShiftState first.`);
  }
  const next: ShiftState = { ...state, roundNumber: state.roundNumber + 1 };
  writeShiftStateAtomic(path, next);
  return next;
}

/**
 * Records `champion` as the night champion, but only when its score is strictly higher than the
 * current champion's (or there is no current champion yet). A repeated merge call for the same
 * experiment — such as a re-run after a crash, before the step's own idempotency guard catches it —
 * can therefore never downgrade or spuriously re-apply the champion.
 */
export function recordNightChampion(path: string, champion: NightChampion): ShiftState {
  const state = readShiftState(path) ?? initShiftState(path);
  if (state.nightChampion !== null && champion.score <= state.nightChampion.score) {
    return state;
  }
  const next: ShiftState = { ...state, nightChampion: champion };
  writeShiftStateAtomic(path, next);
  return next;
}
