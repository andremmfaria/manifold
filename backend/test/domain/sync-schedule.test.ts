import assert from "node:assert/strict";
import test from "node:test";

import { intervalToMinutes } from "../../src/domain/sync-schedule.js";

/**
 * Port of `backend/tests/unit/test_sync_schedule.py` (8 tests) -- Phase E task 7 acceptance gate.
 * `_INTERVAL_MAP` constants verified against the Python source
 * (`backend/src/manifold/domain/sync_schedule.py`): `{"15m":15,"1h":60,"6h":360,"1d":1440}`,
 * default 60, `"manual"` -> `null`, falsy/unknown -> default 60. Zero deltas found.
 */

test("15m maps to 15", () => {
  assert.equal(intervalToMinutes("15m"), 15);
});

test("1h maps to 60", () => {
  assert.equal(intervalToMinutes("1h"), 60);
});

test("6h maps to 360", () => {
  assert.equal(intervalToMinutes("6h"), 360);
});

test("1d maps to 1440", () => {
  assert.equal(intervalToMinutes("1d"), 1440);
});

test("manual returns null", () => {
  assert.equal(intervalToMinutes("manual"), null);
});

test("undefined returns default 60", () => {
  assert.equal(intervalToMinutes(undefined), 60);
});

test("null returns default 60 (Python None equivalent)", () => {
  assert.equal(intervalToMinutes(null), 60);
});

test("empty string returns default 60", () => {
  assert.equal(intervalToMinutes(""), 60);
});

test("unknown value returns default 60", () => {
  assert.equal(intervalToMinutes("2w"), 60);
});
