import assert from "node:assert/strict";
import { test } from "node:test";

import { backoffDelayMs } from "../../src/shift/backoff.js";

test("backoffDelayMs returns 0 before the first try", () => {
  assert.equal(backoffDelayMs(0), 0);
  assert.equal(backoffDelayMs(-1), 0);
});

test("backoffDelayMs doubles with each attempt", () => {
  assert.equal(backoffDelayMs(1, 1000, 60_000), 1000);
  assert.equal(backoffDelayMs(2, 1000, 60_000), 2000);
  assert.equal(backoffDelayMs(3, 1000, 60_000), 4000);
  assert.equal(backoffDelayMs(4, 1000, 60_000), 8000);
});

test("backoffDelayMs caps the delay at maxMs", () => {
  assert.equal(backoffDelayMs(20, 1000, 60_000), 60_000);
});
