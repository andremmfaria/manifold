import assert from "node:assert/strict";
import test from "node:test";

import { AlarmEvaluator } from "../../src/domain/alarm-engine/condition-evaluator.js";
import { AlarmExplainer } from "../../src/domain/alarm-engine/explainer.js";
import {
  AlarmStateMachine,
  DEFAULT_COOLDOWN_MINUTES,
  DEFAULT_REPEAT_COUNT,
} from "../../src/domain/alarm-engine/state-machine.js";
import type { AlarmLike, AlarmStateLike } from "../../src/domain/alarm-engine/state-machine.js";
import type { EvalContext } from "../../src/domain/alarm-engine/types.js";

/**
 * Port of `backend/tests/unit/test_alarm_engine.py` (22 pytest test functions -- verified by
 * counting `def test_` lines against the source, matching the plan's "22-test Python alarm-engine
 * behavioral suite"). Same fixture helpers (`makeAlarm`/`makeState`), same cases, same assertions.
 */

function makeAlarm(overrides: Partial<AlarmLike> = {}): AlarmLike {
  return {
    repeatCount: DEFAULT_REPEAT_COUNT,
    cooldownMinutes: DEFAULT_COOLDOWN_MINUTES,
    notifyOnResolve: false,
    ...overrides,
  };
}

function makeState(state: string, overrides: Partial<AlarmStateLike> = {}): AlarmStateLike {
  return {
    state,
    muteUntil: null,
    consecutiveTrue: 0,
    lastFiredAt: null,
    ...overrides,
  };
}

function ctx(value: Record<string, unknown>): EvalContext {
  return value as unknown as EvalContext;
}

// --- test_leaf_predicates (7 parametrized cases) ---
const leafCases: Array<[unknown, Record<string, unknown>, boolean]> = [
  [{ op: "GT", field: "account.balance", value: 100 }, { account: { balance: 200 } }, true],
  [{ op: "GT", field: "account.balance", value: 100 }, { account: { balance: 50 } }, false],
  [{ op: "LT", field: "account.balance", value: 100 }, { account: { balance: 50 } }, true],
  [{ op: "EQ", field: "account.currency", value: "GBP" }, { account: { currency: "GBP" } }, true],
  [{ op: "NEQ", field: "account.currency", value: "GBP" }, { account: { currency: "USD" } }, true],
  [{ op: "GTE", field: "account.balance", value: 100 }, { account: { balance: 100 } }, true],
  [{ op: "LTE", field: "account.balance", value: 100 }, { account: { balance: 100 } }, true],
];

for (const [condition, context, expected] of leafCases) {
  test(`leaf predicate ${JSON.stringify(condition)} on ${JSON.stringify(context)} -> ${expected}`, () => {
    const [result] = new AlarmEvaluator().evaluate(condition as any, ctx(context));
    assert.equal(result, expected);
  });
}

test("AND: all true", () => {
  const [result] = new AlarmEvaluator().evaluate(
    {
      op: "AND",
      args: [
        { op: "GT", field: "account.balance", value: 0 },
        { op: "EQ", field: "account.currency", value: "GBP" },
      ],
    },
    ctx({ account: { balance: 100, currency: "GBP" } }),
  );
  assert.equal(result, true);
});

test("AND: one false", () => {
  const [result] = new AlarmEvaluator().evaluate(
    {
      op: "AND",
      args: [
        { op: "GT", field: "account.balance", value: 0 },
        { op: "EQ", field: "account.currency", value: "GBP" },
      ],
    },
    ctx({ account: { balance: 100, currency: "USD" } }),
  );
  assert.equal(result, false);
});

test("OR: one true", () => {
  const [result] = new AlarmEvaluator().evaluate(
    {
      op: "OR",
      args: [
        { op: "EQ", field: "account.currency", value: "GBP" },
        { op: "GT", field: "account.balance", value: 100 },
      ],
    },
    ctx({ account: { balance: 150, currency: "USD" } }),
  );
  assert.equal(result, true);
});

test("NOT inverts", () => {
  const [result] = new AlarmEvaluator().evaluate(
    { op: "NOT", args: [{ op: "EQ", field: "account.currency", value: "GBP" }] },
    ctx({ account: { currency: "USD" } }),
  );
  assert.equal(result, true);
});

test("nested AND/OR", () => {
  const [result, explanation] = new AlarmEvaluator().evaluate(
    {
      op: "AND",
      args: [
        { op: "GT", field: "account.balance", value: 0 },
        {
          op: "OR",
          args: [
            { op: "EQ", field: "account.currency", value: "GBP" },
            { op: "EQ", field: "account.currency", value: "EUR" },
          ],
        },
      ],
    },
    ctx({ account: { balance: 10, currency: "EUR" } }),
  );
  assert.equal(result, true);
  assert.ok(explanation.includes("AND"));
  assert.ok(explanation.includes("OR"));
});

test("missing field returns false (resolves to null)", () => {
  const [result] = new AlarmEvaluator().evaluate(
    { op: "EQ", field: "nonexistent.field", value: "x" },
    ctx({}),
  );
  assert.equal(result, false);
});

test("IS_NULL true", () => {
  const [result] = new AlarmEvaluator().evaluate(
    { op: "IS_NULL", field: "account.balance" },
    ctx({ account: { balance: null } }),
  );
  assert.equal(result, true);
});

test("IS_NOT_NULL true", () => {
  const [result] = new AlarmEvaluator().evaluate(
    { op: "IS_NOT_NULL", field: "account.balance" },
    ctx({ account: { balance: 10 } }),
  );
  assert.equal(result, true);
});

test("CONTAINS string", () => {
  const [result] = new AlarmEvaluator().evaluate(
    { op: "CONTAINS", field: "transaction.description", value: "rent" },
    ctx({ transaction: { description: "monthly rent payment" } }),
  );
  assert.equal(result, true);
});

test("IN_LIST", () => {
  const [result] = new AlarmEvaluator().evaluate(
    { op: "IN_LIST", field: "account.currency", value: ["GBP", "EUR"] },
    ctx({ account: { currency: "EUR" } }),
  );
  assert.equal(result, true);
});

test("explanation includes field and value", () => {
  const [, explanation] = new AlarmEvaluator().evaluate(
    { op: "LT", field: "account.balance", value: 100 },
    ctx({ account: { balance: 50 } }),
  );
  assert.ok(explanation.includes("account.balance"));
  assert.ok(explanation.includes("50"));
  assert.ok(explanation.includes("100"));
});

test("explainer formats nested condition", () => {
  const explanation = new AlarmExplainer().explain(
    {
      op: "OR",
      args: [
        { op: "EQ", field: "account.currency", value: "GBP" },
        { op: "GT", field: "account.balance", value: 100 },
      ],
    },
    ctx({ account: { currency: "USD", balance: 150 } }),
    true,
  );
  assert.ok(explanation.includes("account.currency"));
  assert.ok(explanation.includes("account.balance"));
  assert.ok(explanation.includes("OR"));
});

test("ok -> pending on true (repeat_count=2)", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm({ repeatCount: 2 }),
    null,
    true,
    now,
  );
  assert.equal(newState, "pending");
  assert.equal(shouldNotify, false);
});

test("ok -> firing when repeat_count=1", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm({ repeatCount: 1 }),
    null,
    true,
    now,
  );
  assert.equal(newState, "firing");
  assert.equal(shouldNotify, true);
});

test("pending -> firing after repeat_count reached", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const state = makeState("pending", { consecutiveTrue: 1 });
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm({ repeatCount: 2 }),
    state,
    true,
    now,
  );
  assert.equal(newState, "firing");
  assert.equal(shouldNotify, true);
});

test("firing -> resolved on false", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const state = makeState("firing");
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm(),
    state,
    false,
    now,
  );
  assert.equal(newState, "resolved");
  assert.equal(shouldNotify, false);
});

test("firing stays firing on true", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const state = makeState("firing");
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm(),
    state,
    true,
    now,
  );
  assert.equal(newState, "firing");
  assert.equal(shouldNotify, false);
});

test("muted stays muted within window", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const state = makeState("muted", { muteUntil: new Date(now.getTime() + 10 * 60_000) });
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm(),
    state,
    true,
    now,
  );
  assert.equal(newState, "muted");
  assert.equal(shouldNotify, false);
});

test("muted expires and re-evaluates", () => {
  const now = new Date("2025-01-01T00:00:00Z");
  const state = makeState("muted", { muteUntil: new Date(now.getTime() - 60_000) });
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm({ repeatCount: 1 }),
    state,
    true,
    now,
  );
  assert.equal(newState, "firing");
  assert.equal(shouldNotify, true);
});

test("cooldown prevents notify", () => {
  const now = new Date("2025-01-01T12:00:00Z");
  const state = makeState("pending", {
    consecutiveTrue: 1,
    lastFiredAt: new Date(now.getTime() - 5 * 60_000),
  });
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm({ repeatCount: 2, cooldownMinutes: 30 }),
    state,
    true,
    now,
  );
  assert.equal(newState, "firing");
  assert.equal(shouldNotify, false);
});

test("notify_on_resolve flag", () => {
  const now = new Date("2025-01-01T12:00:00Z");
  const state = makeState("firing", { lastFiredAt: new Date(now.getTime() - 2 * 3_600_000) });
  const { newState, shouldNotify } = new AlarmStateMachine().transition(
    makeAlarm({ notifyOnResolve: true, cooldownMinutes: 30 }),
    state,
    false,
    now,
  );
  assert.equal(newState, "resolved");
  assert.equal(shouldNotify, true);
});
