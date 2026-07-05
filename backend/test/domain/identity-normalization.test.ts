import assert from "node:assert/strict";
import { createHmac, hkdfSync } from "node:crypto";
import test from "node:test";

import {
  CURRENCY_SENTINEL,
  MULTI_CURRENCY_PROVIDERS,
  computeIdentifierHmac,
  extractIdentifiers,
  nameSimilarity,
  normalizeAba,
  normalizeCurrency,
  normalizeIban,
  normalizeScan,
} from "../../src/domain/account-identity.js";
import type { AccountIdentityInput } from "../../src/domain/account-identity.js";

/**
 * Port of `backend/tests/unit/test_account_identity.py` (61 tests) -- Phase 2 unit tests for
 * identifier normalization + keyed HMAC. Pure functions, no DB/DEK context needed.
 */

const SECRET = "test-secret-key";

function makeAccount(overrides: Partial<AccountIdentityInput> = {}): AccountIdentityInput {
  return {
    providerAccountId: "acct-001",
    accountType: "TRANSACTION",
    currency: "GBP",
    displayName: "Test Account",
    iban: null,
    sortCode: null,
    accountNumber: null,
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// normalizeIban
// ---------------------------------------------------------------------------

test("normalizeIban: valid IBAN canonical", () => {
  assert.equal(normalizeIban("GB29NWBK60161331926819"), "GB29NWBK60161331926819");
});

test("normalizeIban: valid IBAN lowercase normalized", () => {
  assert.equal(normalizeIban("gb29nwbk60161331926819"), "GB29NWBK60161331926819");
});

test("normalizeIban: valid IBAN with spaces stripped", () => {
  assert.equal(normalizeIban("GB29 NWBK 6016 1331 9268 19"), "GB29NWBK60161331926819");
});

test("normalizeIban: valid IBAN with dashes stripped", () => {
  assert.equal(normalizeIban("GB29-NWBK-6016-1331-9268-19"), "GB29NWBK60161331926819");
});

test("normalizeIban: invalid IBAN wrong checksum rejected", () => {
  assert.equal(normalizeIban("GB00NWBK60161331926819"), null);
});

test("normalizeIban: null returns null", () => {
  assert.equal(normalizeIban(null), null);
});

test("normalizeIban: empty string returns null", () => {
  assert.equal(normalizeIban(""), null);
});

test("normalizeIban: too short returns null", () => {
  assert.equal(normalizeIban("GB29"), null);
});

test("normalizeIban: non-IBAN garbage rejected", () => {
  assert.equal(normalizeIban("NOT-AN-IBAN"), null);
});

test("normalizeIban: German IBAN valid", () => {
  assert.equal(normalizeIban("DE89370400440532013000"), "DE89370400440532013000");
});

test("normalizeIban: German IBAN with spaces", () => {
  assert.equal(normalizeIban("DE89 3704 0044 0532 0130 00"), "DE89370400440532013000");
});

test("normalizeIban: mod97 boundary exactly 1 passes", () => {
  assert.notEqual(normalizeIban("GB29NWBK60161331926819"), null);
});

test("normalizeIban: mod97 boundary not 1 fails", () => {
  assert.equal(normalizeIban("GB29NWBK60161331926820"), null);
});

// ---------------------------------------------------------------------------
// normalizeScan
// ---------------------------------------------------------------------------

test("normalizeScan: clean sort code and number", () => {
  assert.equal(normalizeScan("123456", "12345678"), "123456:12345678");
});

test("normalizeScan: sort code with dashes stripped", () => {
  assert.equal(normalizeScan("12-34-56", "12345678"), "123456:12345678");
});

test("normalizeScan: sort code with spaces stripped", () => {
  assert.equal(normalizeScan("12 34 56", "12345678"), "123456:12345678");
});

test("normalizeScan: account number zero-padded to 8", () => {
  assert.equal(normalizeScan("123456", "123456"), "123456:00123456");
});

test("normalizeScan: account number already 8 digits unchanged", () => {
  assert.equal(normalizeScan("601613", "31926819"), "601613:31926819");
});

test("normalizeScan: sort code null returns null", () => {
  assert.equal(normalizeScan(null, "12345678"), null);
});

test("normalizeScan: account number null returns null", () => {
  assert.equal(normalizeScan("123456", null), null);
});

test("normalizeScan: both null returns null", () => {
  assert.equal(normalizeScan(null, null), null);
});

test("normalizeScan: sort code wrong length returns null (5 digits)", () => {
  assert.equal(normalizeScan("12345", "12345678"), null);
});

test("normalizeScan: sort code 7 digits returns null", () => {
  assert.equal(normalizeScan("1234567", "12345678"), null);
});

test("normalizeScan: empty sort code returns null", () => {
  assert.equal(normalizeScan("", "12345678"), null);
});

test("normalizeScan: empty account number returns null", () => {
  assert.equal(normalizeScan("123456", ""), null);
});

test("normalizeScan: real TrueLayer fixture values", () => {
  assert.equal(normalizeScan("601613", "31926819"), "601613:31926819");
});

// ---------------------------------------------------------------------------
// normalizeAba
// ---------------------------------------------------------------------------

test("normalizeAba: clean routing and number", () => {
  assert.equal(normalizeAba("021000021", "123456789"), "021000021:123456789");
});

test("normalizeAba: routing with dashes stripped", () => {
  assert.equal(normalizeAba("021-000-021", "123456789"), "021000021:123456789");
});

test("normalizeAba: routing null returns null", () => {
  assert.equal(normalizeAba(null, "123456789"), null);
});

test("normalizeAba: account number null returns null", () => {
  assert.equal(normalizeAba("021000021", null), null);
});

test("normalizeAba: both empty returns null", () => {
  assert.equal(normalizeAba("", ""), null);
});

// ---------------------------------------------------------------------------
// normalizeCurrency
// ---------------------------------------------------------------------------

test("normalizeCurrency: uppercase passthrough", () => {
  assert.equal(normalizeCurrency("GBP"), "GBP");
});

test("normalizeCurrency: lowercase uppercased", () => {
  assert.equal(normalizeCurrency("gbp"), "GBP");
});

test("normalizeCurrency: whitespace trimmed", () => {
  assert.equal(normalizeCurrency("  USD  "), "USD");
});

test("normalizeCurrency: null returns sentinel", () => {
  assert.equal(normalizeCurrency(null), CURRENCY_SENTINEL);
});

test("normalizeCurrency: empty returns sentinel", () => {
  assert.equal(normalizeCurrency(""), CURRENCY_SENTINEL);
});

test("normalizeCurrency: whitespace-only returns sentinel", () => {
  assert.equal(normalizeCurrency("   "), CURRENCY_SENTINEL);
});

test("normalizeCurrency: sentinel value is dash", () => {
  assert.equal(CURRENCY_SENTINEL, "-");
});

// ---------------------------------------------------------------------------
// computeIdentifierHmac
// ---------------------------------------------------------------------------

test("computeIdentifierHmac: output is 64-char hex", () => {
  const result = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", SECRET);
  assert.equal(result.length, 64);
  assert.match(result, /^[0-9a-f]+$/);
});

test("computeIdentifierHmac: deterministic same inputs", () => {
  const h1 = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", SECRET);
  const h2 = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", SECRET);
  assert.equal(h1, h2);
});

test("computeIdentifierHmac: different user_id changes digest", () => {
  const h1 = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", SECRET);
  const h2 = computeIdentifierHmac("user-2", "iban", "GB29NWBK60161331926819", SECRET);
  assert.notEqual(h1, h2);
});

test("computeIdentifierHmac: different id_type changes digest (scan vs iban, same value)", () => {
  const h1 = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", SECRET);
  const h2 = computeIdentifierHmac("user-1", "scan", "GB29NWBK60161331926819", SECRET);
  assert.notEqual(h1, h2);
});

test("computeIdentifierHmac: different value changes digest", () => {
  const h1 = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", SECRET);
  const h2 = computeIdentifierHmac("user-1", "iban", "DE89370400440532013000", SECRET);
  assert.notEqual(h1, h2);
});

test("computeIdentifierHmac: different secret changes digest", () => {
  const h1 = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", "secret-a");
  const h2 = computeIdentifierHmac("user-1", "iban", "GB29NWBK60161331926819", "secret-b");
  assert.notEqual(h1, h2);
});

/**
 * Golden vector -- reproduces Python's independent derivation chain (`security/fingerprint.py`'s
 * `test_golden_vector`) using Node's own HKDF/HMAC primitives directly (not via `computeIdentifierHmac`)
 * to lock the algorithm from first principles, matching the Python test's intent exactly.
 */
test("computeIdentifierHmac: golden vector matches independently-derived HKDF+HMAC chain", () => {
  const secret = "golden-secret";
  const key = Buffer.from(
    hkdfSync(
      "sha256",
      Buffer.from(secret, "utf8"),
      Buffer.alloc(32),
      Buffer.from("manifold-fingerprint", "utf8"),
      32,
    ),
  );
  const preimage = "user-golden:iban:GB29NWBK60161331926819";
  const expected = createHmac("sha256", key).update(preimage, "utf8").digest("hex");

  const result = computeIdentifierHmac("user-golden", "iban", "GB29NWBK60161331926819", secret);
  assert.equal(result, expected);
  assert.equal(result.length, 64);
});

// ---------------------------------------------------------------------------
// extractIdentifiers
// ---------------------------------------------------------------------------

test("extractIdentifiers: iban-only account", () => {
  const rows = extractIdentifiers(
    makeAccount({ iban: "GB29NWBK60161331926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.equal(rows.length, 1);
  const [idType, valueHmac, currency] = rows[0];
  assert.equal(idType, "iban");
  assert.equal(valueHmac.length, 64);
  assert.equal(currency, CURRENCY_SENTINEL);
});

test("extractIdentifiers: scan-only account", () => {
  const rows = extractIdentifiers(
    makeAccount({ sortCode: "601613", accountNumber: "31926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.equal(rows.length, 1);
  const [idType, , currency] = rows[0];
  assert.equal(idType, "scan");
  assert.equal(currency, CURRENCY_SENTINEL);
});

test("extractIdentifiers: iban and scan both emitted", () => {
  const rows = extractIdentifiers(
    makeAccount({ iban: "GB29NWBK60161331926819", sortCode: "601613", accountNumber: "31926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  const types = new Set(rows.map((r) => r[0]));
  assert.deepEqual(types, new Set(["iban", "scan"]));
});

test("extractIdentifiers: invalid iban skipped", () => {
  const rows = extractIdentifiers(
    makeAccount({ iban: "GB00NWBK60161331926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.ok(!rows.some((r) => r[0] === "iban"));
});

test("extractIdentifiers: scan missing sort_code skipped", () => {
  const rows = extractIdentifiers(
    makeAccount({ accountNumber: "31926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.ok(!rows.some((r) => r[0] === "scan"));
});

test("extractIdentifiers: scan missing account_number skipped", () => {
  const rows = extractIdentifiers(
    makeAccount({ sortCode: "601613" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.ok(!rows.some((r) => r[0] === "scan"));
});

test("extractIdentifiers: no-identifier account returns empty list (Wise-no-details)", () => {
  const rows = extractIdentifiers(
    makeAccount({ accountNumber: "12345678" }),
    "user-1",
    "wise",
    SECRET,
  );
  assert.deepEqual(rows, []);
});

test("extractIdentifiers: completely bare account returns empty list", () => {
  const rows = extractIdentifiers(makeAccount(), "user-1", "truelayer", SECRET);
  assert.deepEqual(rows, []);
});

test("extractIdentifiers: single-currency provider uses sentinel", () => {
  const rows = extractIdentifiers(
    makeAccount({ iban: "GB29NWBK60161331926819", currency: "GBP" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.ok(rows.every((r) => r[2] === CURRENCY_SENTINEL));
});

test("extractIdentifiers: multi-currency provider uses real currency (temporary MULTI_CURRENCY_PROVIDERS mutation)", () => {
  // Mirrors Python's `monkeypatch.setattr(mod, "MULTI_CURRENCY_PROVIDERS", frozenset({"wise"}))` --
  // the exported binding is typed `ReadonlySet` for callers, but the underlying object is a real
  // mutable `Set`; cast + restore in `finally` gives the same temporary-override semantics pytest's
  // monkeypatch fixture provides, without editing the module under test.
  const mutable = MULTI_CURRENCY_PROVIDERS as unknown as Set<string>;
  mutable.add("wise");
  try {
    const rows = extractIdentifiers(
      makeAccount({ iban: "GB29NWBK60161331926819", currency: "USD" }),
      "user-1",
      "wise",
      SECRET,
    );
    assert.equal(rows[0][2], "USD");
  } finally {
    mutable.delete("wise");
  }
});

test("extractIdentifiers: hmac is deterministic across calls", () => {
  const account = makeAccount({ iban: "GB29NWBK60161331926819" });
  const rows1 = extractIdentifiers(account, "user-1", "truelayer", SECRET);
  const rows2 = extractIdentifiers(account, "user-1", "truelayer", SECRET);
  assert.deepEqual(rows1, rows2);
});

test("extractIdentifiers: different user_id yields different hmac", () => {
  const account = makeAccount({ iban: "GB29NWBK60161331926819" });
  const rows1 = extractIdentifiers(account, "user-1", "truelayer", SECRET);
  const rows2 = extractIdentifiers(account, "user-2", "truelayer", SECRET);
  assert.notEqual(rows1[0][1], rows2[0][1]);
});

test("extractIdentifiers: scan account_number zero-padded (short vs padded produce same hmac)", () => {
  const rowsShort = extractIdentifiers(
    makeAccount({ sortCode: "601613", accountNumber: "123456" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  const rowsPadded = extractIdentifiers(
    makeAccount({ sortCode: "601613", accountNumber: "00123456" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.equal(rowsShort[0][1], rowsPadded[0][1]);
});

test("extractIdentifiers: iban with spaces same hmac as clean", () => {
  const rowsSpaced = extractIdentifiers(
    makeAccount({ iban: "GB29 NWBK 6016 1331 9268 19" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  const rowsClean = extractIdentifiers(
    makeAccount({ iban: "GB29NWBK60161331926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.equal(rowsSpaced[0][1], rowsClean[0][1]);
});

test("extractIdentifiers: iban lowercase same hmac as uppercase", () => {
  const rowsLower = extractIdentifiers(
    makeAccount({ iban: "gb29nwbk60161331926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  const rowsUpper = extractIdentifiers(
    makeAccount({ iban: "GB29NWBK60161331926819" }),
    "user-1",
    "truelayer",
    SECRET,
  );
  assert.equal(rowsLower[0][1], rowsUpper[0][1]);
});

test("extractIdentifiers: MULTI_CURRENCY_PROVIDERS set is empty by default (§6 gate)", () => {
  assert.deepEqual(MULTI_CURRENCY_PROVIDERS, new Set());
});

// ---------------------------------------------------------------------------
// nameSimilarity -- ported EXACTLY as account_identity.py's `_name_similarity` implements it: a
// trigram-Jaccard character-overlap ratio, NOT `difflib.SequenceMatcher` (the plan doc's guess was
// wrong; the Python source itself was read line-by-line to confirm). Reference pairs below have
// their expected ratios computed by hand from the trigram-Jaccard definition itself, so this test
// suite doubles as the algorithm's own spec-compliance record (same intent as the Python
// docstring's "test itself acts as the spec-compliance record").
// ---------------------------------------------------------------------------

test("nameSimilarity: null/undefined either side returns 0", () => {
  assert.equal(nameSimilarity(null, "x"), 0);
  assert.equal(nameSimilarity("x", null), 0);
  assert.equal(nameSimilarity(undefined, undefined), 0);
});

test("nameSimilarity: exact match after lowercase+trim short-circuits to 1.0", () => {
  assert.equal(nameSimilarity("Test Bank", "test bank"), 1.0);
  assert.equal(nameSimilarity("  My Savings  ", "my savings"), 1.0);
});

test("nameSimilarity: disjoint trigram sets (no shared 3-char substring) -> 0.0", () => {
  // "abc" -> {"abc"} (len==3, exactly one trigram); "xyz" -> {"xyz"}; no overlap.
  assert.equal(nameSimilarity("abc", "xyz"), 0.0);
});

test("nameSimilarity: single-trigram-overlap reference pair -> 1/3", () => {
  // "abcd" -> {"abc","bcd"}; "abce" -> {"abc","bce"}. Intersection {"abc"} (size 1),
  // union {"abc","bcd","bce"} (size 3) -> 1/3.
  const result = nameSimilarity("abcd", "abce");
  assert.ok(Math.abs(result - 1 / 3) < 1e-9, `expected ~0.3333, got ${result}`);
});

test("nameSimilarity: shorter-than-3-chars strings compare as a single whole-string trigram", () => {
  // Python: `trigrams(s) = {s[i:i+3] for i in range(len(s)-2)} if len(s) >= 3 else {s}` -- a
  // 2-char string yields the set containing the WHOLE string, not per-character trigrams.
  assert.equal(nameSimilarity("ab", "ab"), 1.0); // equal-after-trim short-circuit
  assert.equal(nameSimilarity("ab", "cd"), 0.0); // {"ab"} vs {"cd"}, no overlap, union size 2
});

test("nameSimilarity: partial word overlap reference pair (realistic display-name case)", () => {
  // "Chase Checking" vs "Chase Savings" -- share the "chase " prefix's trigrams but diverge after.
  const a = "chase checking";
  const b = "chase savings";
  const trigramsOf = (s: string): Set<string> => {
    const out = new Set<string>();
    for (let i = 0; i <= s.length - 3; i++) out.add(s.slice(i, i + 3));
    return out;
  };
  const tgA = trigramsOf(a);
  const tgB = trigramsOf(b);
  const union = new Set([...tgA, ...tgB]);
  let intersection = 0;
  for (const t of tgA) if (tgB.has(t)) intersection++;
  const expected = intersection / union.size;

  assert.equal(nameSimilarity("Chase Checking", "Chase Savings"), expected);
  // Sanity: this pair is neither identical nor disjoint -- a real partial-overlap case.
  assert.ok(expected > 0 && expected < 1);
});
