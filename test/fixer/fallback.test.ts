import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { FALLBACK_NOTE, fallbackConfigPath, writeFallbackConfig } from "../../src/fixer/fallback.js";

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "nsv-fallback-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const PROPOSAL = {
  experimentId: "exp-1",
  catalogueEntryId: "imgsz",
  settings: { imgsz: 640 },
  targetClusterId: "false_positives",
  rationale: "try a bigger image size"
};

test("fallbackConfigPath is under configs/experiments/, inside the allow-list", () => {
  const path = fallbackConfigPath(dir, "exp-1");
  assert.equal(path, join(dir, "configs", "experiments", "exp-1.json"));
});

test("writeFallbackConfig writes the proposal's settings, marked with the fallback note", () => {
  const path = writeFallbackConfig(dir, PROPOSAL);
  assert.ok(existsSync(path));

  const written = JSON.parse(readFileSync(path, "utf8"));
  assert.equal(written.experimentId, "exp-1");
  assert.equal(written.catalogueEntryId, "imgsz");
  assert.deepEqual(written.settings, { imgsz: 640 });
  assert.equal(written.targetClusterId, "false_positives");
  assert.equal(written.note, FALLBACK_NOTE);
  assert.equal(written.note, "fallback: no Tirion");
});

test("writeFallbackConfig refuses to overwrite an existing fallback config for the same experiment", () => {
  writeFallbackConfig(dir, PROPOSAL);
  assert.throws(() => writeFallbackConfig(dir, PROPOSAL), /already exists/);
});
