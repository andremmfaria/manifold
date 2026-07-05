import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";
import { MikroORM } from "@mikro-orm/sqlite";
import { Decimal } from "decimal.js";

import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { Balance } from "../../src/entities/cards.js";
import { SyncRun } from "../../src/entities/sync.js";
import { User } from "../../src/entities/users.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmDefinitionVersion,
  AlarmEvaluationResult,
  AlarmFiringEvent,
  AlarmState,
} from "../../src/entities/alarms.js";
import { withDekContext } from "../../src/crypto/dek-context.js";
import { evaluateAlarm } from "../../src/domain/alarm-engine/evaluator-service.js";
import {
  deepEqual,
  planConditionUpdate,
} from "../../src/domain/alarm-engine/condition-versioning.js";
import { NoopJobsClient } from "../../src/jobs/client.js";

const ENTITIES = [
  User,
  ProviderConnection,
  Account,
  Balance,
  SyncRun,
  AlarmDefinition,
  AlarmState,
  AlarmAccountAssignment,
  AlarmEvaluationResult,
  AlarmFiringEvent,
  AlarmDefinitionVersion,
] as const;

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [...ENTITIES],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

async function seedUserAndAccount(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  dek: Buffer,
  accountCurrency = "GBP",
) {
  const now = new Date();
  const usersEm = orm.em.fork();
  const user = usersEm.create(User, {
    username: `owner-${crypto.randomUUID()}`,
    passwordHash: "x",
    isSuperadmin: false,
    isActive: true,
    mustChangePassword: false,
    encryptedDek: Buffer.alloc(0),
    createdAt: now,
    updatedAt: now,
  });
  await usersEm.flush();

  const em = orm.em.fork();
  const { connection, account } = await withDekContext(dek, async () => {
    const userRef = em.getReference(User, user.id);
    const connection = em.create(ProviderConnection, {
      user: userRef,
      providerType: "json",
      status: "active",
      authStatus: "connected",
      createdAt: now,
      updatedAt: now,
    });
    const account = em.create(Account, {
      user: userRef,
      providerConnection: connection,
      providerAccountId: "acct-1",
      accountType: "current",
      currency: accountCurrency,
      displayName: "Main account",
      isActive: true,
      createdAt: now,
      updatedAt: now,
    });
    await em.flush();
    return { connection, account };
  });

  return { user, connection, account };
}

test("golden case 23: condition change snapshots OLD condition + bumps condition_version; unchanged condition writes no version row", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x11);
    const { user } = await seedUserAndAccount(orm, dek);
    const em = orm.em.fork();

    const conditionV1 = { op: "LT", field: "account.balance", value: 100 };
    const conditionV2 = { op: "LT", field: "account.balance", value: 50 };

    const alarm = await withDekContext(dek, async () => {
      const alarm = em.create(AlarmDefinition, {
        user: em.getReference(User, user.id),
        name: "Low balance",
        condition: conditionV1,
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      await em.flush();
      return alarm;
    });

    // Update 1: condition changes -> version snapshot of the OLD condition + version bump.
    await withDekContext(dek, async () => {
      const plan = planConditionUpdate(
        { condition: alarm.condition, conditionVersion: alarm.conditionVersion },
        conditionV2,
      );
      assert.notEqual(plan.versionSnapshot, null);
      assert.equal(plan.versionSnapshot!.version, 1);
      assert.deepEqual(plan.versionSnapshot!.condition, conditionV1);
      assert.equal(plan.nextConditionVersion, 2);

      em.create(AlarmDefinitionVersion, {
        alarmDefinition: alarm,
        version: plan.versionSnapshot!.version,
        condition: plan.versionSnapshot!.condition,
        changedAt: new Date(),
      });
      alarm.condition = plan.nextCondition;
      alarm.conditionVersion = plan.nextConditionVersion;
      await em.flush();
    });

    // Update 2: condition unchanged (same value re-sent, as the Python PATCH handler always does
    // when the field is present) -> no new version row, no version bump.
    await withDekContext(dek, async () => {
      const plan = planConditionUpdate(
        { condition: alarm.condition, conditionVersion: alarm.conditionVersion },
        conditionV2,
      );
      assert.equal(plan.versionSnapshot, null);
      assert.equal(plan.nextConditionVersion, 2);
      alarm.condition = plan.nextCondition;
      alarm.conditionVersion = plan.nextConditionVersion;
      await em.flush();
    });

    const readEm = orm.em.fork();
    const versions = await withDekContext(dek, () =>
      readEm.find(AlarmDefinitionVersion, { alarmDefinition: alarm.id }),
    );
    assert.equal(
      versions.length,
      1,
      "unchanged-condition update must not write a second version row",
    );
    assert.equal(versions[0]!.version, 1);
    assert.deepEqual(versions[0]!.condition, conditionV1);

    const reloadedAlarm = await withDekContext(dek, () =>
      readEm.findOneOrFail(AlarmDefinition, { id: alarm.id }),
    );
    assert.equal(reloadedAlarm.conditionVersion, 2);
    assert.deepEqual(reloadedAlarm.condition, conditionV2);
  } finally {
    await orm.close();
  }
});

test("deepEqual: key-order-independent for objects, order-sensitive for arrays (matches Python dict/list ==)", () => {
  assert.equal(deepEqual({ a: 1, b: 2 }, { b: 2, a: 1 }), true);
  assert.equal(deepEqual({ a: [1, 2] }, { a: [2, 1] }), false);
  assert.equal(
    deepEqual({ op: "AND", args: [{ op: "EQ" }] }, { op: "AND", args: [{ op: "EQ" }] }),
    true,
  );
});

test("golden case 24 + notify-rule regression: pending -> firing notifies (repeat_count=2)", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x22);
    const { user, account } = await seedUserAndAccount(orm, dek);
    const jobsClient = new NoopJobsClient();
    const em = orm.em.fork();

    const alarm = await withDekContext(dek, async () => {
      const alarm = em.create(AlarmDefinition, {
        user: em.getReference(User, user.id),
        name: "Low balance",
        condition: { op: "LT", field: "account.balance", value: 100 },
        conditionVersion: 1,
        status: "active",
        repeatCount: 2,
        forDurationMinutes: 0,
        cooldownMinutes: 0,
        notifyOnResolve: false,
      });
      em.create(AlarmAccountAssignment, { alarm, account });
      em.create(Balance, {
        account,
        current: new Decimal("50.00"),
        available: new Decimal("50.00"),
        currency: "GBP",
        recordedAt: new Date(),
        createdAt: new Date(),
      });
      await em.flush();
      return alarm;
    });

    // Cycle 1: no prior AlarmState -> previousState "ok", eval true, repeat_count=2 -> "pending", no notify.
    const cycle1 = await withDekContext(dek, () =>
      evaluateAlarm({ em, alarm, now: new Date("2025-01-01T00:00:00Z"), jobsClient }),
    );
    assert.equal(cycle1.newState, "pending");
    assert.equal(cycle1.shouldNotify, false);
    assert.equal(jobsClient.calls.length, 0);

    // Cycle 2: previousState "pending", consecutive_true carried from cycle 1 -> reaches
    // repeat_count -> "firing", notify=true. THIS is the pending->firing notify-rule case the
    // plan calls "the only path when repeat_count > 1" -- a literal ok->firing-only port would
    // never notify here.
    const readAlarm = await withDekContext(dek, () =>
      em.fork().findOneOrFail(AlarmDefinition, { id: alarm.id }),
    );
    const cycle2 = await withDekContext(dek, () =>
      evaluateAlarm({ em, alarm: readAlarm, now: new Date("2025-01-01T00:05:00Z"), jobsClient }),
    );
    assert.equal(cycle2.newState, "firing");
    assert.equal(cycle2.shouldNotify, true);
    assert.equal(
      jobsClient.calls.length,
      1,
      "dispatch_alarm_notifications must be enqueued on pending->firing",
    );
    assert.equal(jobsClient.calls[0]!.alarmFiringEventId, cycle2.firingEvent!.id);
  } finally {
    await orm.close();
  }
});

test("golden case 24 + notify-rule regression: resolved -> firing re-notifies (via the confirmed pending hop)", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x33);
    const { user, account } = await seedUserAndAccount(orm, dek);
    const jobsClient = new NoopJobsClient();
    const em = orm.em.fork();

    const alarm = await withDekContext(dek, async () => {
      const alarm = em.create(AlarmDefinition, {
        user: em.getReference(User, user.id),
        name: "Low balance",
        condition: { op: "LT", field: "account.balance", value: 100 },
        conditionVersion: 1,
        status: "active",
        repeatCount: 2,
        forDurationMinutes: 0,
        cooldownMinutes: 0,
        notifyOnResolve: false,
      });
      em.create(AlarmAccountAssignment, { alarm, account });
      await em.flush();
      return alarm;
    });

    async function setBalance(current: string) {
      await withDekContext(dek, async () => {
        const balanceEm = em.fork();
        balanceEm.create(Balance, {
          account: balanceEm.getReference(Account, account.id),
          current: new Decimal(current),
          available: new Decimal(current),
          currency: "GBP",
          recordedAt: new Date(),
          createdAt: new Date(),
        });
        await balanceEm.flush();
      });
    }

    async function run(now: string) {
      const currentAlarm = await withDekContext(dek, () =>
        em.fork().findOneOrFail(AlarmDefinition, { id: alarm.id }),
      );
      return withDekContext(dek, () =>
        evaluateAlarm({ em, alarm: currentAlarm, now: new Date(now), jobsClient }),
      );
    }

    // Drive the alarm to "firing" first (repeat_count=2 needs 2 consecutive true reads).
    await setBalance("50.00");
    const c1 = await run("2025-01-01T00:00:00Z");
    assert.equal(c1.newState, "pending");
    const c2 = await run("2025-01-01T00:05:00Z");
    assert.equal(c2.newState, "firing");
    assert.equal(jobsClient.calls.length, 1);

    // firing -> resolved (condition now false). notify_on_resolve is false, so no dispatch.
    await setBalance("500.00");
    const c3 = await run("2025-01-01T00:10:00Z");
    assert.equal(c3.newState, "resolved");
    assert.equal(c3.shouldNotify, false);
    assert.equal(
      jobsClient.calls.length,
      1,
      "no dispatch on firing->resolved with notify_on_resolve=false",
    );

    // resolved -> pending (condition true again). Empirically confirmed against the Python
    // source: `_resolve_next_state`'s "resolved" branch always returns "pending" (or "ok"),
    // unconditionally -- it never returns "firing" directly, regardless of repeat_count. So this
    // hop must NOT notify yet.
    await setBalance("50.00");
    const c4 = await run("2025-01-01T00:15:00Z");
    assert.equal(c4.newState, "pending");
    assert.equal(c4.shouldNotify, false);
    assert.equal(jobsClient.calls.length, 1, "resolved->pending itself must not notify");

    // pending -> firing (second consecutive true read since the resolve). This is the real
    // "alarm resolved, then re-fired" notification the plan's "resolved -> firing" language
    // describes at the product level -- the notify-triggering single transition() call is
    // classified pending->firing, not resolved->firing (see state-machine.ts's doc comment for
    // the full empirical trace).
    const c5 = await run("2025-01-01T00:20:00Z");
    assert.equal(c5.newState, "firing");
    assert.equal(c5.shouldNotify, true);
    assert.equal(
      jobsClient.calls.length,
      2,
      "the resolved-alarm re-fire must dispatch a second notification",
    );
  } finally {
    await orm.close();
  }
});

test("context: Balance.current is used (NOT .available); latest row picked by recorded_at DESC, created_at DESC; currency falls back to account.currency", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x44);
    const { user, account } = await seedUserAndAccount(orm, dek, "EUR");
    const jobsClient = new NoopJobsClient();
    const em = orm.em.fork();

    const alarm = await withDekContext(dek, async () => {
      const alarm = em.create(AlarmDefinition, {
        user: em.getReference(User, user.id),
        name: "Balance check",
        // .available is deliberately the OPPOSITE of what should match, so a wrong `.available`
        // read would flip this assertion.
        condition: { op: "EQ", field: "account.balance", value: "10.00" },
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      em.create(AlarmAccountAssignment, { alarm, account });

      // Older row (by recorded_at) with a currency set -- must be superseded by the newer row.
      em.create(Balance, {
        account,
        current: new Decimal("999.00"),
        available: new Decimal("10.00"),
        currency: "USD",
        recordedAt: new Date("2024-01-01T00:00:00Z"),
        createdAt: new Date("2024-01-01T00:00:00Z"),
      });
      // Newest row (by recorded_at): current=10.00 (matches condition), available=999.00 (must
      // NOT be read), currency intentionally null so the account.currency fallback is exercised.
      em.create(Balance, {
        account,
        current: new Decimal("10.00"),
        available: new Decimal("999.00"),
        currency: null,
        recordedAt: new Date("2024-06-01T00:00:00Z"),
        createdAt: new Date("2024-06-01T00:00:00Z"),
      });
      await em.flush();
      return alarm;
    });

    const result = await withDekContext(dek, () =>
      evaluateAlarm({ em, alarm, now: new Date(), jobsClient }),
    );
    assert.equal(
      result.aggregateResult,
      true,
      "must match on .current=10.00 from the newest row, not .available",
    );

    const snapshot = result.evaluationRow.contextSnapshot as {
      account: { account: { balance: string; currency: string } };
    };
    assert.equal(
      snapshot.account.account.currency,
      "EUR",
      "currency falls back to account.currency when balance.currency is null",
    );
  } finally {
    await orm.close();
  }
});

test("OR-across-accounts aggregation: result is true if ANY assigned account matches, explanation is ' OR '-joined", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x55);
    const { user, account: accountA } = await seedUserAndAccount(orm, dek);
    const em = orm.em.fork();
    const jobsClient = new NoopJobsClient();

    const alarm = await withDekContext(dek, async () => {
      const userRef = em.getReference(User, user.id);
      const connectionB = em.create(ProviderConnection, {
        user: userRef,
        providerType: "json",
        status: "active",
        authStatus: "connected",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
      const accountB = em.create(Account, {
        user: userRef,
        providerConnection: connectionB,
        providerAccountId: "acct-2",
        accountType: "current",
        currency: "GBP",
        displayName: "Second account",
        isActive: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      });

      const alarm = em.create(AlarmDefinition, {
        user: userRef,
        name: "Low balance (any account)",
        condition: { op: "LT", field: "account.balance", value: 100 },
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      em.create(AlarmAccountAssignment, { alarm, account: accountA });
      em.create(AlarmAccountAssignment, { alarm, account: accountB });

      // Both accounts match -- exercises the " OR "-join of >1 matched explanation.
      em.create(Balance, {
        account: accountA,
        current: new Decimal("10.00"),
        currency: "GBP",
        recordedAt: new Date(),
        createdAt: new Date(),
      });
      em.create(Balance, {
        account: accountB,
        current: new Decimal("20.00"),
        currency: "GBP",
        recordedAt: new Date(),
        createdAt: new Date(),
      });
      await em.flush();
      return alarm;
    });

    const result = await withDekContext(dek, () =>
      evaluateAlarm({ em, alarm, now: new Date(), jobsClient }),
    );
    assert.equal(result.aggregateResult, true);
    assert.ok(
      result.evaluationRow.explanation!.includes(" OR "),
      `expected ' OR '-joined explanation, got: ${result.evaluationRow.explanation}`,
    );
  } finally {
    await orm.close();
  }
});

test("dispatch enqueue: firingEvent id passed to jobsClient.dispatchAlarmNotifications is the persisted row's id", async () => {
  const orm = await makeOrm();
  try {
    const dek = Buffer.alloc(32, 0x66);
    const { user, account } = await seedUserAndAccount(orm, dek);
    const jobsClient = new NoopJobsClient();
    const em = orm.em.fork();

    const alarm = await withDekContext(dek, async () => {
      const alarm = em.create(AlarmDefinition, {
        user: em.getReference(User, user.id),
        name: "Low balance",
        condition: { op: "LT", field: "account.balance", value: 100 },
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      em.create(AlarmAccountAssignment, { alarm, account });
      em.create(Balance, {
        account,
        current: new Decimal("10.00"),
        currency: "GBP",
        recordedAt: new Date(),
        createdAt: new Date(),
      });
      await em.flush();
      return alarm;
    });

    const result = await withDekContext(dek, () =>
      evaluateAlarm({ em, alarm, now: new Date(), jobsClient }),
    );
    assert.equal(result.newState, "firing");
    assert.equal(jobsClient.calls.length, 1);
    assert.equal(jobsClient.calls[0]!.alarmFiringEventId, result.firingEvent!.id);

    const readEm = orm.em.fork();
    const persisted = await withDekContext(dek, () =>
      readEm.findOneOrFail(AlarmFiringEvent, { id: result.firingEvent!.id }),
    );
    assert.equal(persisted.id, jobsClient.calls[0]!.alarmFiringEventId);
  } finally {
    await orm.close();
  }
});
