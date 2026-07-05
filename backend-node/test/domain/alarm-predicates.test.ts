import assert from "node:assert/strict";
import test from "node:test";
import { Decimal } from "decimal.js";

import {
  evaluatePredicate,
  formatFieldValue,
  operatorSymbol,
  resolveField,
} from "../../src/domain/alarm-engine/predicates.js";
import { UnsupportedOperatorError } from "../../src/domain/alarm-engine/types.js";
import type { EvalContext } from "../../src/domain/alarm-engine/types.js";

/**
 * Edge-case coverage beyond the direct 22-test port (`alarm-engine.test.ts`): the 14-operator
 * dispatch table, case-sensitivity, MATCHES/re.search semantics, unknown-operator/missing-field
 * behavior, SYNC_FAILED/CONSENT_EXPIRING_WITHIN_DAYS's context-fallback resolution, and
 * Decimal-aware comparisons (since real balance values arrive as `decimal.js` `Decimal` instances,
 * not plain JS numbers, per `EncryptedDecimalType`).
 */

function ctx(value: Record<string, unknown> = {}): EvalContext {
  return value as unknown as EvalContext;
}

test("all 14 operators are registered and dispatch without throwing on well-formed input", () => {
  const ops = [
    "EQ",
    "NEQ",
    "GT",
    "GTE",
    "LT",
    "LTE",
    "CONTAINS",
    "STARTS_WITH",
    "MATCHES",
    "IN_LIST",
    "IS_NULL",
    "IS_NOT_NULL",
    "SYNC_FAILED",
    "CONSENT_EXPIRING_WITHIN_DAYS",
  ];
  assert.equal(ops.length, 14);
  for (const op of ops) {
    assert.doesNotThrow(() => evaluatePredicate(op, "x", "x", ctx()));
  }
});

test("unknown operator throws (matches Python's ValueError)", () => {
  assert.throws(() => evaluatePredicate("BOGUS", 1, 1, ctx()), UnsupportedOperatorError);
  assert.throws(() => evaluatePredicate("BOGUS", 1, 1, ctx()), /Unsupported operator: BOGUS/);
});

test("resolveField: missing field resolves to null, never throws", () => {
  assert.equal(resolveField("account.balance", ctx({})), null);
  assert.equal(resolveField(null, ctx({ account: { balance: 1 } })), null);
  assert.equal(resolveField(undefined, ctx({ account: { balance: 1 } })), null);
  assert.equal(resolveField("account.nested.deep", ctx({ account: { balance: 1 } })), null);
});

test("CONTAINS is case-sensitive", () => {
  assert.equal(evaluatePredicate("CONTAINS", "monthly RENT payment", "rent", ctx()), false);
  assert.equal(evaluatePredicate("CONTAINS", "monthly rent payment", "rent", ctx()), true);
});

test("STARTS_WITH is case-sensitive", () => {
  assert.equal(evaluatePredicate("STARTS_WITH", "Tesco Store", "tesco", ctx()), false);
  assert.equal(evaluatePredicate("STARTS_WITH", "Tesco Store", "Tesco", ctx()), true);
});

test("MATCHES is case-sensitive and uses re.search (unanchored) semantics", () => {
  assert.equal(evaluatePredicate("MATCHES", "ABC123", "abc", ctx()), false);
  // search semantics: pattern need not anchor at the start of the string.
  assert.equal(evaluatePredicate("MATCHES", "prefix-ABC-suffix", "ABC", ctx()), true);
  assert.equal(evaluatePredicate("MATCHES", "foo123bar", "\\d+", ctx()), true);
});

test("MATCHES: invalid regex pattern returns false instead of throwing", () => {
  assert.equal(evaluatePredicate("MATCHES", "anything", "[unterminated", ctx()), false);
  assert.equal(evaluatePredicate("MATCHES", "anything", "(unterminated", ctx()), false);
});

test("MATCHES: null actual or expected returns false", () => {
  assert.equal(evaluatePredicate("MATCHES", null, "x", ctx()), false);
  assert.equal(evaluatePredicate("MATCHES", "x", null, ctx()), false);
});

test("GT/LT with mismatched incomparable types returns false, not a throw (TypeError parity)", () => {
  assert.equal(evaluatePredicate("GT", "abc", 5, ctx()), false);
  assert.equal(evaluatePredicate("GT", { a: 1 }, 5, ctx()), false);
});

test("GT/GTE/LT/LTE with Decimal actual value (real Balance.current shape)", () => {
  const balance = new Decimal("150.00");
  assert.equal(evaluatePredicate("GT", balance, 100, ctx()), true);
  assert.equal(evaluatePredicate("LT", balance, 100, ctx()), false);
  assert.equal(evaluatePredicate("GTE", balance, "150.00", ctx()), true);
  assert.equal(evaluatePredicate("EQ", balance, "150.00", ctx()), true);
  assert.equal(
    evaluatePredicate("EQ", balance, "150.000", ctx()),
    true,
    "Decimal equality ignores trailing-zero scale, matching Python Decimal == Decimal",
  );
});

test("IN_LIST with a Decimal actual against a plain-number list", () => {
  const balance = new Decimal("100");
  assert.equal(evaluatePredicate("IN_LIST", balance, [50, 100, 150], ctx()), true);
  assert.equal(evaluatePredicate("IN_LIST", balance, [50, 150], ctx()), false);
});

test("IN_LIST: null expected returns false; string expected is a scalar equality, not membership", () => {
  assert.equal(evaluatePredicate("IN_LIST", "a", null, ctx()), false);
  assert.equal(evaluatePredicate("IN_LIST", "a", "abc", ctx()), false);
  assert.equal(evaluatePredicate("IN_LIST", "abc", "abc", ctx()), true);
});

test("SYNC_FAILED falls back to context sync_run.status when actual is null", () => {
  assert.equal(
    evaluatePredicate("SYNC_FAILED", null, null, ctx({ sync_run: { status: "failed" } })),
    true,
  );
  assert.equal(
    evaluatePredicate("SYNC_FAILED", null, null, ctx({ sync_run: { status: "success" } })),
    false,
  );
  assert.equal(evaluatePredicate("SYNC_FAILED", "failed", null, ctx({})), true);
});

test("CONSENT_EXPIRING_WITHIN_DAYS falls back to context provider_connection.consent_expires_at", () => {
  const soon = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
  const far = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  assert.equal(
    evaluatePredicate(
      "CONSENT_EXPIRING_WITHIN_DAYS",
      null,
      5,
      ctx({ provider_connection: { consent_expires_at: soon } }),
    ),
    true,
  );
  assert.equal(
    evaluatePredicate(
      "CONSENT_EXPIRING_WITHIN_DAYS",
      null,
      5,
      ctx({ provider_connection: { consent_expires_at: far } }),
    ),
    false,
  );
});

test("CONSENT_EXPIRING_WITHIN_DAYS: ISO string consent_expires_at is parsed", () => {
  const soon = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
  assert.equal(evaluatePredicate("CONSENT_EXPIRING_WITHIN_DAYS", soon, 5, ctx({})), true);
});

test("CONSENT_EXPIRING_WITHIN_DAYS: unparseable value returns false", () => {
  assert.equal(evaluatePredicate("CONSENT_EXPIRING_WITHIN_DAYS", "not-a-date", 5, ctx({})), false);
});

test("operatorSymbol returns the documented symbol for every operator, and the op itself for unknowns", () => {
  assert.equal(operatorSymbol("EQ"), "=");
  assert.equal(operatorSymbol("GTE"), ">=");
  assert.equal(operatorSymbol("SYNC_FAILED"), "sync_failed");
  assert.equal(operatorSymbol("BOGUS"), "BOGUS");
});

test("formatFieldValue: null -> 'null', booleans -> 'true'/'false', arrays recurse", () => {
  assert.equal(formatFieldValue("x", null, ctx()), "null");
  assert.equal(formatFieldValue("x", true, ctx()), "true");
  assert.equal(formatFieldValue("x", false, ctx()), "false");
  assert.equal(formatFieldValue("x", [1, 2], ctx()), "[1, 2]");
});

test("formatFieldValue: Decimal formats with currency symbol resolved via sibling '.currency' field", () => {
  const value = formatFieldValue(
    "account.balance",
    new Decimal("42.5"),
    ctx({ account: { currency: "GBP" } }),
  );
  assert.equal(value, "£42.50");
});
