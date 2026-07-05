import assert from "node:assert/strict";
import test from "node:test";

import {
  computeContentHash,
  computeTier1Hash,
  normalizeDescription,
} from "../../src/domain/transaction-fingerprint.js";

/**
 * Port of `backend/tests/unit/test_transaction_fingerprint.py` (29 tests) -- Phase E task 3
 * acceptance gate. `amount` is passed as a decimal STRING (e.g. `"4.50"`), never a `Decimal`/
 * `number`, per `transaction-fingerprint.ts`'s doc comment on decimal.js's trailing-zero loss --
 * this is the direct Node equivalent of the Python tests' `Decimal("4.50")` literals.
 *
 * Byte-exact parity confirmed against Python-generated reference vectors: see
 * `/tmp/claude-1000/-home-andremmfaria-projects/8e065003-a934-4df0-a1a4-5a5598e0cbe6/scratchpad/gen_fingerprint_refs.py`
 * (throwaway script, run via `uv run python` inside `backend/`'s env) -- every hash and
 * `normalizeDescription` output below was cross-checked against that script's output and matched
 * byte-for-byte before being pinned here.
 */

const IDENTITY_ID = "ident-abc-123";
const SECRET_KEY = "test-secret-key-for-unit-tests-only-32chars";

// ── normalizeDescription ─────────────────────────────────────────────────────

test("normalize_description strips whitespace", () => {
  assert.equal(normalizeDescription("  STARBUCKS LONDON  "), "starbucks london");
});

test("normalize_description collapses internal spaces", () => {
  // "e1" is a 2-char location code that matches the suffix pattern
  assert.equal(normalizeDescription("STARBUCKS  LONDON   E1"), "starbucks london");
});

test("normalize_description lowercases", () => {
  assert.equal(normalizeDescription("AMAZON.CO.UK"), "amazon.co.uk");
});

test("normalize_description strips reference number suffix", () => {
  // REF123456 (9 chars) -> stripped; "E1" is then a 2-char location code -> stripped
  const result = normalizeDescription("STARBUCKS LONDON E1 REF123456");
  assert.notEqual(result, null);
  assert.ok(!result!.includes("ref123456"));
  assert.ok(!result!.includes("REF123456"));
});

test("normalize_description strips location code suffix", () => {
  assert.equal(normalizeDescription("WAITROSE E1"), "waitrose");
});

test("normalize_description returns null for blank", () => {
  assert.equal(normalizeDescription(null), null);
  assert.equal(normalizeDescription(""), null);
  assert.equal(normalizeDescription("   "), null);
});

test("normalize_description returns null if too short after strip", () => {
  assert.equal(normalizeDescription("AB"), null);
  assert.equal(normalizeDescription("abc"), null);
});

test("normalize_description truncates at 128", () => {
  const long = "a".repeat(200);
  const result = normalizeDescription(long);
  assert.notEqual(result, null);
  assert.equal(result!.length, 128);
});

test("normalize_description reference stripped same as without (spec Sec5b)", () => {
  const base = "STARBUCKS LONDON E1";
  const withRef = "STARBUCKS LONDON E1 REF123456";
  assert.equal(normalizeDescription(base), normalizeDescription(withRef));
});

// ── computeTier1Hash ──────────────────────────────────────────────────────────

test("tier1 hash is 64 hex chars", () => {
  const h = computeTier1Hash(IDENTITY_ID, "txn-001", SECRET_KEY);
  assert.notEqual(h, null);
  assert.equal(h!.length, 64);
  assert.ok(/^[0-9a-f]+$/.test(h!));
});

test("tier1 hash deterministic", () => {
  const h1 = computeTier1Hash(IDENTITY_ID, "txn-001", SECRET_KEY);
  const h2 = computeTier1Hash(IDENTITY_ID, "txn-001", SECRET_KEY);
  assert.equal(h1, h2);
});

test("tier1 hash different identity ids", () => {
  const h1 = computeTier1Hash("ident-A", "txn-001", SECRET_KEY);
  const h2 = computeTier1Hash("ident-B", "txn-001", SECRET_KEY);
  assert.notEqual(h1, h2);
});

test("tier1 hash different txn ids", () => {
  const h1 = computeTier1Hash(IDENTITY_ID, "txn-001", SECRET_KEY);
  const h2 = computeTier1Hash(IDENTITY_ID, "txn-002", SECRET_KEY);
  assert.notEqual(h1, h2);
});

test("tier1 hash normalizes txn id (strip + lower)", () => {
  const h1 = computeTier1Hash(IDENTITY_ID, "TXN-001", SECRET_KEY);
  const h2 = computeTier1Hash(IDENTITY_ID, "  txn-001  ", SECRET_KEY);
  assert.equal(h1, h2);
});

test("tier1 hash returns null for blank inputs", () => {
  assert.equal(computeTier1Hash("", "txn-001", SECRET_KEY), null);
  assert.equal(computeTier1Hash(IDENTITY_ID, "", SECRET_KEY), null);
  assert.equal(computeTier1Hash(IDENTITY_ID, "   ", SECRET_KEY), null);
});

test("tier1 hash golden vector is stable and byte-exact vs Python reference", () => {
  const h = computeTier1Hash("ident-gold", "txn-gold-001", SECRET_KEY);
  assert.notEqual(h, null);
  assert.equal(h!.length, 64);
  const h2 = computeTier1Hash("ident-gold", "txn-gold-001", SECRET_KEY);
  assert.equal(h, h2);
  // Pinned against the Python reference-vector script (see file doc comment above).
  assert.equal(h, "ea5af734dd855a383f3c7cbc02af32a4123e44a223d95b9e98005352fe8da439");
});

// ── computeContentHash ────────────────────────────────────────────────────────

test("content hash is 64 hex chars", () => {
  const h = computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", "STARBUCKS LONDON", SECRET_KEY);
  assert.notEqual(h, null);
  assert.equal(h!.length, 64);
  assert.ok(/^[0-9a-f]+$/.test(h!));
});

test("content hash deterministic", () => {
  const args = [IDENTITY_ID, "4.50", "2024-01-15", "STARBUCKS LONDON"] as const;
  const h1 = computeContentHash(...args, SECRET_KEY);
  const h2 = computeContentHash(...args, SECRET_KEY);
  assert.equal(h1, h2);
});

test("content hash strips trailing ref in description (spec Sec5b acceptance)", () => {
  const h1 = computeContentHash(
    IDENTITY_ID,
    "4.50",
    "2024-01-15",
    "STARBUCKS LONDON E1",
    SECRET_KEY,
  );
  const h2 = computeContentHash(
    IDENTITY_ID,
    "4.50",
    "2024-01-15",
    "STARBUCKS LONDON E1 REF123456",
    SECRET_KEY,
  );
  assert.equal(h1, h2);
});

test("content hash returns null for null description", () => {
  assert.equal(computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", null, SECRET_KEY), null);
});

test("content hash returns null for short description", () => {
  assert.equal(computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", "AB", SECRET_KEY), null);
});

test("content hash returns null for null amount", () => {
  assert.equal(computeContentHash(IDENTITY_ID, null, "2024-01-15", "STARBUCKS", SECRET_KEY), null);
});

test("content hash returns null for blank date", () => {
  assert.equal(computeContentHash(IDENTITY_ID, "4.50", "", "STARBUCKS", SECRET_KEY), null);
  assert.equal(computeContentHash(IDENTITY_ID, "4.50", null, "STARBUCKS", SECRET_KEY), null);
});

test("content hash returns null for blank identity id", () => {
  assert.equal(computeContentHash("", "4.50", "2024-01-15", "STARBUCKS", SECRET_KEY), null);
});

test("content hash different amounts", () => {
  const h1 = computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", "STARBUCKS", SECRET_KEY);
  const h2 = computeContentHash(IDENTITY_ID, "5.00", "2024-01-15", "STARBUCKS", SECRET_KEY);
  assert.notEqual(h1, h2);
});

test("content hash different dates", () => {
  const h1 = computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", "STARBUCKS", SECRET_KEY);
  const h2 = computeContentHash(IDENTITY_ID, "4.50", "2024-01-16", "STARBUCKS", SECRET_KEY);
  assert.notEqual(h1, h2);
});

test("content hash different identities", () => {
  const h1 = computeContentHash("ident-A", "4.50", "2024-01-15", "STARBUCKS", SECRET_KEY);
  const h2 = computeContentHash("ident-B", "4.50", "2024-01-15", "STARBUCKS", SECRET_KEY);
  assert.notEqual(h1, h2);
});

// ── Label separation ─────────────────────────────────────────────────────────

test("tier1 and content hash differ for same inputs (HKDF label separation)", () => {
  const t1 = computeTier1Hash(IDENTITY_ID, "starbucks london", SECRET_KEY);
  const t2 = computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", "starbucks london", SECRET_KEY);
  assert.notEqual(t1, null);
  assert.notEqual(t2, null);
  assert.notEqual(t1, t2);
});

// ── Date truncation ───────────────────────────────────────────────────────────

test("content hash truncates datetime to date", () => {
  const hDate = computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", "STARBUCKS", SECRET_KEY);
  const hDatetime = computeContentHash(
    IDENTITY_ID,
    "4.50",
    "2024-01-15T12:34:56Z",
    "STARBUCKS",
    SECRET_KEY,
  );
  assert.equal(hDate, hDatetime);
});

// ── Byte-exact reference vectors (Python-generated, see file doc comment) ────

test("normalize_description reference vectors match Python byte-exact", () => {
  assert.equal(normalizeDescription("  STARBUCKS LONDON  "), "starbucks london");
  assert.equal(normalizeDescription("STARBUCKS  LONDON   E1"), "starbucks london");
  assert.equal(normalizeDescription("AMAZON.CO.UK"), "amazon.co.uk");
  assert.equal(normalizeDescription("STARBUCKS LONDON E1 REF123456"), "starbucks london");
  assert.equal(normalizeDescription("WAITROSE E1"), "waitrose");
});

test("content hash reference vectors match Python byte-exact", () => {
  assert.equal(
    computeContentHash(IDENTITY_ID, "4.50", "2024-01-15", "STARBUCKS LONDON", SECRET_KEY),
    "709833e663aacf6b3d631ccff305ac9b505447c6d5163703cd1efaa1ed6428b5",
  );
  assert.equal(
    computeContentHash(IDENTITY_ID, "5.00", "2024-01-15", "STARBUCKS", SECRET_KEY),
    "f1f28411cc00c5b20075ed4ea4c3773ca25222aea029e6e5cf1bbf7b635bff43",
  );
  assert.equal(
    computeContentHash(IDENTITY_ID, "4.50", "2024-01-16", "STARBUCKS", SECRET_KEY),
    "09255b342aeff9e39c66155ad25558accd097a865c9fc6b6fa75525f20cce0b9",
  );
});

test("tier1 hash reference vectors match Python byte-exact", () => {
  assert.equal(
    computeTier1Hash(IDENTITY_ID, "txn-001", SECRET_KEY),
    "26a578ec149d70a41b8370688654cd0f543f0e0e536c015d4e3dac94f68dadf7",
  );
  assert.equal(
    computeTier1Hash("ident-A", "txn-001", SECRET_KEY),
    "5b4f352762001471866f7c7a5e74d90b86404f417fb3b6caca8aee78a5e996cd",
  );
  assert.equal(
    computeTier1Hash("ident-B", "txn-001", SECRET_KEY),
    "8b5f200dea628e03ab9dd578b243e3c55c4ccbfb8bc0e557e65997549bc74f6c",
  );
  assert.equal(
    computeTier1Hash(IDENTITY_ID, "txn-002", SECRET_KEY),
    "9ccbb7ab4e21463f913b0b39fab0e1d83faacedb465f03d9096d40e323639763",
  );
});
