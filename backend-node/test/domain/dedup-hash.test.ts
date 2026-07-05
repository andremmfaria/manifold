import assert from "node:assert/strict";
import test from "node:test";

import { legacyDedupHash } from "../../src/db/dedup.js";

/**
 * Port of `backend/tests/unit/test_dedup_hash.py` (4 tests) -- Phase E task 2 acceptance gate
 * (legacy dedup hash format, quoted char-for-char in the migration plan). The MD5 primitive
 * itself already lives in `src/db/dedup.ts` (Phase C, golden-case-3-verified byte-exact against
 * Python's `md5(f"{connection_id}:{provider_transaction_id}")`) -- reused here rather than
 * reimplemented, per the task's "golden cases 1-4 already covered, reuse don't duplicate"
 * instruction extended to this identical-in-spirit case.
 */

test("dedup hash deterministic", () => {
  const h1 = legacyDedupHash("conn-001", "txn-001");
  const h2 = legacyDedupHash("conn-001", "txn-001");
  assert.equal(h1, h2);
});

test("dedup hash different connections", () => {
  const h1 = legacyDedupHash("conn-001", "txn-001");
  const h2 = legacyDedupHash("conn-002", "txn-001");
  assert.notEqual(h1, h2);
});

test("dedup hash different transactions", () => {
  const h1 = legacyDedupHash("conn-001", "txn-001");
  const h2 = legacyDedupHash("conn-001", "txn-002");
  assert.notEqual(h1, h2);
});

test("dedup hash is hex string, 32 chars", () => {
  const h = legacyDedupHash("conn-001", "txn-001");
  assert.equal(typeof h, "string");
  assert.equal(h.length, 32);
  assert.ok(/^[0-9a-f]+$/.test(h));
});
