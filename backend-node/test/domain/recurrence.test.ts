import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Decimal } from "decimal.js";

import { analyzeGroup } from "../../src/domain/recurrence.js";
import type { Transaction } from "../../src/entities/transactions.js";
import type { TransactionObservation } from "../../src/domain/recurrence.js";

// Ported 1:1 from backend/tests/unit/test_recurrence.py, which calls
// `RecurrenceDetector(session=None)._analyze_group(observations)` directly (no DB touched).
// Node's equivalent pure entrypoint is the standalone `analyzeGroup` function (see recurrence.ts
// design note) -- `transaction` is a stub object, matching Python's `SimpleNamespace()` stand-in.

function stubTransaction(): Transaction {
  return {} as Transaction;
}

function observation(
  merchantPattern: string,
  merchantLabel: string | null,
  amount: string,
  day: string,
): TransactionObservation {
  return {
    transaction: stubTransaction(),
    merchantPattern,
    merchantLabel,
    amount: new Decimal(amount),
    transactionAt: new Date(day),
  };
}

test("cadence detection: monthly", () => {
  const observations = [
    observation("gym membership", "Gym Membership", "12.50", "2025-01-01T00:00:00Z"),
    observation("gym membership", "Gym Membership", "12.50", "2025-02-01T00:00:00Z"),
    observation("gym membership", "Gym Membership", "12.50", "2025-03-01T00:00:00Z"),
    observation("gym membership", "Gym Membership", "12.50", "2025-04-01T00:00:00Z"),
  ];

  const match = analyzeGroup(observations);

  assert.ok(match !== null);
  assert.ok(match.cadenceDays >= 28 && match.cadenceDays <= 31);
  assert.ok(match.cadenceStddev / ((31 + 28 + 31) / 3) < 0.15);
});

test("cadence detection: weekly", () => {
  const observations = [
    observation("salary", "Salary", "100.00", "2025-01-01T00:00:00Z"),
    observation("salary", "Salary", "100.00", "2025-01-08T00:00:00Z"),
    observation("salary", "Salary", "100.00", "2025-01-15T00:00:00Z"),
    observation("salary", "Salary", "100.00", "2025-01-22T00:00:00Z"),
  ];

  const match = analyzeGroup(observations);

  assert.ok(match !== null);
  assert.equal(match.cadenceDays, 7);
  assert.ok(match.confidence > 0);
});

test("irregular cadence with high CV is rejected", () => {
  const observations = [
    observation("rent", "Rent", "1000.00", "2025-01-01T00:00:00Z"),
    observation("rent", "Rent", "1000.00", "2025-01-08T00:00:00Z"),
    observation("rent", "Rent", "1000.00", "2025-02-20T00:00:00Z"),
    observation("rent", "Rent", "1000.00", "2025-04-30T00:00:00Z"),
  ];

  assert.equal(analyzeGroup(observations), null);
});

test("confidence scales with occurrence count", () => {
  const four = [
    observation("netflix", "Netflix", "9.99", "2025-01-01T00:00:00Z"),
    observation("netflix", "Netflix", "9.99", "2025-02-01T00:00:00Z"),
    observation("netflix", "Netflix", "9.99", "2025-03-01T00:00:00Z"),
    observation("netflix", "Netflix", "9.99", "2025-04-01T00:00:00Z"),
  ];
  const six = [
    ...four,
    observation("netflix", "Netflix", "9.99", "2025-05-01T00:00:00Z"),
    observation("netflix", "Netflix", "9.99", "2025-06-01T00:00:00Z"),
  ];

  const fourMatch = analyzeGroup(four);
  const sixMatch = analyzeGroup(six);

  assert.ok(fourMatch !== null);
  assert.ok(sixMatch !== null);
  assert.ok(sixMatch.confidence > fourMatch.confidence);
});

// Golden fixture cross-check (g_recurrence_detection, dbharness/golden-fixtures.json): a 4-point
// Netflix series with inter-arrivals 30/31/28 must produce the SAMPLE stdev (1.5275...), not the
// population stdev (1.2472...), and the independently-verified confidence formula value.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const goldenFixturesPath = path.resolve(
  __dirname,
  "../../../.plans/redesign/dbharness/golden-fixtures.json",
);

test("golden fixture g_recurrence_detection: sample stdev and confidence match reference values", () => {
  const golden = JSON.parse(readFileSync(goldenFixturesPath, "utf8")) as Array<{
    test_id: string;
    captured_outputs: Record<string, unknown>;
  }>;
  const fixture = golden.find((f) => f.test_id === "g_recurrence_detection");
  assert.ok(fixture, "g_recurrence_detection fixture not found in golden-fixtures.json");

  const referenceSampleStdev = fixture.captured_outputs.reference_sample_stdev_n_minus_1 as number;
  const referencePopulationStdev = fixture.captured_outputs.reference_population_stdev_n as number;
  const referenceConfidence = fixture.captured_outputs.reference_confidence_formula_value as number;
  assert.equal(referenceSampleStdev, 1.5275252316519468);
  assert.equal(referencePopulationStdev, 1.247219128924647);
  assert.equal(referenceConfidence, 0.37940415417997375);

  const observations = buildNetflixObservations();
  const match = analyzeGroup(observations);
  assert.ok(match !== null);

  // Sample stdev, not population -- this is the load-bearing assertion (plan §8 Phase E task 4).
  assert.ok(
    Math.abs(match.cadenceStddev - referenceSampleStdev) < 1e-9,
    `expected sample stdev ${referenceSampleStdev}, got ${match.cadenceStddev}`,
  );
  assert.notEqual(match.cadenceStddev.toFixed(4), referencePopulationStdev.toFixed(4));

  assert.equal(match.confidence.toFixed(4), "0.3794");
  assert.ok(
    Math.abs(match.confidence - referenceConfidence) < 1e-9,
    `expected confidence ${referenceConfidence}, got ${match.confidence}`,
  );
});

function buildNetflixObservations(): TransactionObservation[] {
  const dates = [
    "2026-04-06T00:55:48.059310+00:00",
    "2026-05-06T00:55:48.059310+00:00",
    "2026-06-06T00:55:48.059310+00:00",
    "2026-07-04T00:55:48.059310+00:00",
  ];
  return dates.map((day) => observation("netflix", "Netflix", "-9.99", day));
}
