import assert from "node:assert/strict";
import test from "node:test";

import { shouldAutoSync } from "../../src/domain/sync-engine.js";

/**
 * Port of `backend/tests/unit/test_sync_engine_gating.py` (4 tests) -- Phase E task 2 acceptance
 * gate for `sync_all_active`'s per-connection auto-sync gating logic.
 *
 * The Python tests exercise the full `SyncEngine.sync_all_active` with mocked DB/lock/provider
 * collaborators, asserting on whether `sync_connection` was called. The Node port doesn't yet
 * have an equivalent full orchestration method (that's Phase F, once the provider registry and
 * DB session plumbing land) -- Phase E's `shouldAutoSync` is the exact gating predicate
 * `sync_all_active` evaluates per-connection (`interval_to_minutes` + manual-never-auto +
 * elapsed-vs-interval), so these tests assert the same four scenarios directly against it.
 */

test("skips a connection synced 2 minutes ago with sync_interval=1h", () => {
  const now = new Date("2024-01-01T12:00:00Z");
  const recentSync = new Date(now.getTime() - 2 * 60_000);
  const due = shouldAutoSync({ syncInterval: "1h", lastSyncAt: recentSync, now });
  assert.equal(due, false);
});

test("syncs a connection last synced 2h ago with sync_interval=1h", () => {
  const now = new Date("2024-01-01T12:00:00Z");
  const oldSync = new Date(now.getTime() - 2 * 60 * 60_000);
  const due = shouldAutoSync({ syncInterval: "1h", lastSyncAt: oldSync, now });
  assert.equal(due, true);
});

test("syncs a never-synced connection (last_sync_at=null) regardless of interval", () => {
  const now = new Date("2024-01-01T12:00:00Z");
  const due = shouldAutoSync({ syncInterval: "1h", lastSyncAt: null, now });
  assert.equal(due, true);
});

test("never auto-syncs a manual connection", () => {
  const now = new Date("2024-01-01T12:00:00Z");
  const due = shouldAutoSync({ syncInterval: "manual", lastSyncAt: null, now });
  assert.equal(due, false);
});
