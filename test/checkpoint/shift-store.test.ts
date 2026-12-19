import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import {
  initShiftState,
  readShiftState,
  recordNightChampion,
  recordRoundCompleted,
  writeShiftState
} from "../../src/checkpoint/shift-store.js";

let dir: string;
let storePath: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-shift-store-"));
  storePath = join(dir, "shift-state.json");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

test("readShiftState returns null when the file does not exist", () => {
  assert.equal(readShiftState(storePath), null);
});

test("initShiftState creates a fresh state (round 0, no champion) when none exists", () => {
  const state = initShiftState(storePath, () => "2026-12-19T02:00:00.000Z");
  assert.deepEqual(state, {
    shiftStartedAt: "2026-12-19T02:00:00.000Z",
    roundNumber: 0,
    nightChampion: null
  });
  assert.deepEqual(readShiftState(storePath), state);
});

test("initShiftState returns the existing state unchanged when the file already exists", () => {
  const first = initShiftState(storePath, () => "2026-12-19T02:00:00.000Z");
  const second = initShiftState(storePath, () => "2026-12-19T03:00:00.000Z");
  assert.deepEqual(second, first);
  assert.equal(second.shiftStartedAt, "2026-12-19T02:00:00.000Z");
});

test("writeShiftState overwrites the file and readShiftState reads it back", () => {
  writeShiftState(storePath, { shiftStartedAt: "t0", roundNumber: 3, nightChampion: null });
  assert.deepEqual(readShiftState(storePath), {
    shiftStartedAt: "t0",
    roundNumber: 3,
    nightChampion: null
  });
});

test("recordRoundCompleted advances roundNumber by one and keeps shiftStartedAt and nightChampion", () => {
  initShiftState(storePath, () => "t0");
  recordNightChampion(storePath, { experimentId: "exp-1", score: 1, mergedAt: "t1" });

  const next = recordRoundCompleted(storePath);
  assert.equal(next.roundNumber, 1);
  assert.equal(next.shiftStartedAt, "t0");
  assert.deepEqual(next.nightChampion, { experimentId: "exp-1", score: 1, mergedAt: "t1" });

  const again = recordRoundCompleted(storePath);
  assert.equal(again.roundNumber, 2);
});

test("recordRoundCompleted throws when there is no shift state yet", () => {
  assert.throws(() => recordRoundCompleted(storePath), /No shift state/);
});

test("recordNightChampion sets the first champion when there is none yet", () => {
  initShiftState(storePath, () => "t0");
  const state = recordNightChampion(storePath, { experimentId: "exp-1", score: 5, mergedAt: "t1" });
  assert.deepEqual(state.nightChampion, { experimentId: "exp-1", score: 5, mergedAt: "t1" });
});

test("recordNightChampion replaces the champion only when the new score is strictly higher", () => {
  initShiftState(storePath, () => "t0");
  recordNightChampion(storePath, { experimentId: "exp-1", score: 5, mergedAt: "t1" });

  const tied = recordNightChampion(storePath, { experimentId: "exp-2", score: 5, mergedAt: "t2" });
  assert.equal(tied.nightChampion?.experimentId, "exp-1", "a tie never replaces the champion");

  const lower = recordNightChampion(storePath, { experimentId: "exp-3", score: 1, mergedAt: "t3" });
  assert.equal(lower.nightChampion?.experimentId, "exp-1", "a lower score never replaces the champion");

  const higher = recordNightChampion(storePath, { experimentId: "exp-4", score: 9, mergedAt: "t4" });
  assert.equal(higher.nightChampion?.experimentId, "exp-4", "a strictly higher score replaces the champion");
});

test("recordNightChampion initializes the shift state itself when called before initShiftState", () => {
  const state = recordNightChampion(storePath, { experimentId: "exp-1", score: 1, mergedAt: "t1" });
  assert.equal(state.roundNumber, 0);
  assert.deepEqual(state.nightChampion, { experimentId: "exp-1", score: 1, mergedAt: "t1" });
});
