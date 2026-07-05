import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { evaluateAlarm } from "../../src/domain/alarm-engine/evaluator-service.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmDefinitionVersion,
  NotifierConfig,
} from "../../src/entities/alarms.js";
import { User } from "../../src/entities/users.js";
import { NoopJobsClient } from "../../src/jobs/client.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `alarms` handler tests -- port of `api/alarms.py`'s 10 operations, plus golden case 23
 * (condition versioning) and a golden-24-style check that `domain/alarm-engine/evaluator-service.ts`
 * enqueues `dispatch_alarm_notifications` via the injected `JobsClient` on a qualifying transition
 * (see `handlers/alarms.ts`'s top doc comment for why that check targets the domain function
 * directly rather than the `evaluateAlarmsNow` HTTP route, which only enqueues the global cron
 * trigger, matching `api/alarms.py::evaluate_alarms_now` exactly).
 */

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

async function seedAccount(orm: MikroORM, owner: User, currency = "GBP"): Promise<Account> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const connection = ownerEm.create(ProviderConnection, {
      user: ownerEm.getReference(User, owner.id),
      providerType: "json",
      status: "active",
      authStatus: "connected",
    } as never);
    const account = ownerEm.create(Account, {
      user: ownerEm.getReference(User, owner.id),
      providerConnection: connection,
      providerAccountId: `acct-${crypto.randomUUID()}`,
      accountType: "TRANSACTION",
      currency,
      isActive: true,
    } as never);
    await ownerEm.flush();
    return account;
  });
}

test("createAlarm: valid payload -> 201, state defaults to ok, account/notifier ids echoed", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "aowner", password: "aowner-password-1" });
    const account = await seedAccount(orm, owner);
    const app = buildApp(orm);
    const cookies = await login(app, "aowner", "aowner-password-1");

    const res = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: {
        name: "Low balance",
        condition: { op: "GT", field: "account.balance", value: 0 },
        account_ids: [account.id],
        notifier_ids: [],
      },
    });
    assert.equal(res.status, 201);
    const body = res.body as Record<string, unknown>;
    assert.equal(body.name, "Low balance");
    assert.equal(body.state, "ok");
    assert.equal(body.condition_version, 1);
    assert.deepEqual(body.account_ids, [account.id]);
    assert.deepEqual(body.notifier_ids, []);
  } finally {
    await orm.close();
  }
});

test("createAlarm: empty account_ids -> 422 account_ids_required", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "aempty", password: "aempty-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "aempty", "aempty-password-1");
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: { name: "x", condition: { op: "IS_NOT_NULL", field: "account.id" }, account_ids: [] },
    });
    assert.equal(res.status, 422);
    assert.deepEqual(res.body, { detail: { error: "account_ids_required" } });
  } finally {
    await orm.close();
  }
});

test("createAlarm: account_id not owned by caller -> 422 invalid_account_ids", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "aowns", password: "aowns-password-1" });
    const other = await makeUser(orm, { username: "aother", password: "aother-password-1" });
    const otherAccount = await seedAccount(orm, other);
    const app = buildApp(orm);
    const cookies = await login(app, "aowns", "aowns-password-1");
    void owner;

    const res = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: {
        name: "x",
        condition: { op: "IS_NOT_NULL", field: "account.id" },
        account_ids: [otherAccount.id],
      },
    });
    assert.equal(res.status, 422);
    assert.deepEqual(res.body, { detail: { error: "invalid_account_ids" } });
  } finally {
    await orm.close();
  }
});

test("getAlarm: an alarm owned by a different user 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "gowner", password: "gowner-password-1" });
    const stranger = await makeUser(orm, {
      username: "gstranger",
      password: "gstranger-password-1",
    });
    const account = await seedAccount(orm, owner);
    const app = buildApp(orm);
    const ownerCookies = await login(app, "gowner", "gowner-password-1");

    const create = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies: ownerCookies,
      body: {
        name: "Mine",
        condition: { op: "IS_NOT_NULL", field: "account.id" },
        account_ids: [account.id],
      },
    });
    assert.equal(create.status, 201);
    const alarmId = (create.body as { id: string }).id;

    const strangerCookies = await login(app, "gstranger", "gstranger-password-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/alarms/${alarmId}`,
      cookies: strangerCookies,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("updateAlarm: changing the condition snapshots the OLD condition into AlarmDefinitionVersion and bumps condition_version (golden case 23); an unchanged condition writes no version row", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "vowner", password: "vowner-password-1" });
    const account = await seedAccount(orm, owner);
    const app = buildApp(orm);
    const cookies = await login(app, "vowner", "vowner-password-1");

    const originalCondition = { op: "EQ", field: "account.currency", value: "GBP" };
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: { name: "Cond", condition: originalCondition, account_ids: [account.id] },
    });
    assert.equal(create.status, 201);
    const alarmId = (create.body as { id: string }).id;

    // Same condition (round-tripped through JSON) -> no version bump, no version row.
    const noop = await request(app, {
      method: "PATCH",
      path: `/api/v1/alarms/${alarmId}`,
      cookies,
      body: { condition: { op: "EQ", field: "account.currency", value: "GBP" } },
    });
    assert.equal(noop.status, 200);
    assert.equal((noop.body as { condition_version: number }).condition_version, 1);

    const newCondition = { op: "EQ", field: "account.currency", value: "USD" };
    const changed = await request(app, {
      method: "PATCH",
      path: `/api/v1/alarms/${alarmId}`,
      cookies,
      body: { condition: newCondition },
    });
    assert.equal(changed.status, 200);
    const changedBody = changed.body as { condition_version: number; condition: unknown };
    assert.equal(changedBody.condition_version, 2);
    assert.deepEqual(changedBody.condition, newCondition);

    const versions = await withUserDek(orm.em.fork(), owner.id, SECRET_KEY, async (ownerEm) => {
      return ownerEm.find(AlarmDefinitionVersion, { alarmDefinition: alarmId } as never);
    });
    assert.equal(versions.length, 1);
    assert.equal(versions[0]!.version, 1);
    assert.deepEqual(versions[0]!.condition, originalCondition);
  } finally {
    await orm.close();
  }
});

test("muteAlarm/unmuteAlarm: sets/clears state + mute_until", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "mowner", password: "mowner-password-1" });
    const account = await seedAccount(orm, owner);
    const app = buildApp(orm);
    const cookies = await login(app, "mowner", "mowner-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: {
        name: "Mute me",
        condition: { op: "IS_NOT_NULL", field: "account.id" },
        account_ids: [account.id],
      },
    });
    const alarmId = (create.body as { id: string }).id;

    const muteUntil = new Date(Date.now() + 3600_000).toISOString();
    const muted = await request(app, {
      method: "POST",
      path: `/api/v1/alarms/${alarmId}/mute`,
      cookies,
      body: { mute_until: muteUntil },
    });
    assert.equal(muted.status, 200);
    const mutedBody = muted.body as { state: string; mute_until?: string };
    assert.equal(mutedBody.state, "muted");
    assert.ok(mutedBody.mute_until);

    const unmuted = await request(app, {
      method: "POST",
      path: `/api/v1/alarms/${alarmId}/unmute`,
      cookies,
    });
    assert.equal(unmuted.status, 200);
    const unmutedBody = unmuted.body as { state: string; mute_until?: string };
    assert.equal(unmutedBody.state, "ok");
    assert.equal(unmutedBody.mute_until, undefined);
  } finally {
    await orm.close();
  }
});

test("muteAlarm: a naive mute_until (no UTC offset) -> 422 invalid_mute_until", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "mnaive", password: "mnaive-password-1" });
    const account = await seedAccount(orm, owner);
    const app = buildApp(orm);
    const cookies = await login(app, "mnaive", "mnaive-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: {
        name: "x",
        condition: { op: "IS_NOT_NULL", field: "account.id" },
        account_ids: [account.id],
      },
    });
    const alarmId = (create.body as { id: string }).id;

    const res = await request(app, {
      method: "POST",
      path: `/api/v1/alarms/${alarmId}/mute`,
      cookies,
      body: { mute_until: "2030-01-01T00:00:00" },
    });
    assert.equal(res.status, 422);
    assert.deepEqual(res.body, { detail: { error: "invalid_mute_until" } });
  } finally {
    await orm.close();
  }
});

test("deleteAlarm: soft delete -> 200 with status archived (not 204)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "downer", password: "downer-password-1" });
    const account = await seedAccount(orm, owner);
    const app = buildApp(orm);
    const cookies = await login(app, "downer", "downer-password-1");
    const create = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: {
        name: "Delete me",
        condition: { op: "IS_NOT_NULL", field: "account.id" },
        account_ids: [account.id],
      },
    });
    const alarmId = (create.body as { id: string }).id;

    const res = await request(app, {
      method: "DELETE",
      path: `/api/v1/alarms/${alarmId}`,
      cookies,
    });
    assert.equal(res.status, 200);
    assert.equal((res.body as { status: string }).status, "archived");
  } finally {
    await orm.close();
  }
});

test("evaluateAlarmsNow: regular user -> 403; superadmin -> 202 and enqueues triggerEvaluateAllAlarms via the jobs client", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "eregular", password: "eregular-password-1" });
    const admin = await makeUser(orm, {
      username: "eadmin",
      password: "eadmin-password-1",
      role: "superadmin",
    });
    void admin;
    const jobsClient = new NoopJobsClient();
    const app = buildApp(orm, { jobsClient });

    const regularCookies = await login(app, "eregular", "eregular-password-1");
    const forbidden = await request(app, {
      method: "POST",
      path: "/api/v1/alarms/evaluate",
      cookies: regularCookies,
    });
    assert.equal(forbidden.status, 403);

    const adminCookies = await login(app, "eadmin", "eadmin-password-1");
    const accepted = await request(app, {
      method: "POST",
      path: "/api/v1/alarms/evaluate",
      cookies: adminCookies,
    });
    assert.equal(accepted.status, 202);
    assert.deepEqual(accepted.body, { status: "queued" });
    assert.equal(jobsClient.evaluateNowCalls.length, 1);
  } finally {
    await orm.close();
  }
});

test("golden-24-style: domain/alarm-engine's evaluateAlarm enqueues dispatch_alarm_notifications via the JobsClient on an ok->firing transition", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "fowner", password: "fowner-password-1" });
    const account = await seedAccount(orm, owner, "GBP");
    const jobsClient = new NoopJobsClient();

    const em = orm.em.fork();
    const firingEvent = await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      const alarm = ownerEm.create(AlarmDefinition, {
        user: ownerEm.getReference(User, owner.id),
        name: "Currency check",
        condition: { op: "EQ", field: "account.currency", value: "GBP" },
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      ownerEm.create(AlarmAccountAssignment, {
        alarm,
        account: ownerEm.getReference(Account, account.id),
      });
      await ownerEm.flush();

      const result = await evaluateAlarm({ em: ownerEm, alarm, now: new Date(), jobsClient });
      assert.equal(result.newState, "firing");
      assert.equal(result.shouldNotify, true);
      return result.firingEvent;
    });

    assert.ok(firingEvent);
    assert.equal(jobsClient.calls.length, 1);
    assert.equal(jobsClient.calls[0]!.alarmFiringEventId, firingEvent!.id);
  } finally {
    await orm.close();
  }
});

test("getAlarmHistory/getAlarmFirings: readable through the HTTP layer after a direct evaluateAlarm call", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "howner", password: "howner-password-1" });
    const account = await seedAccount(orm, owner, "GBP");
    const jobsClient = new NoopJobsClient();

    let alarmId = "";
    const em = orm.em.fork();
    await withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
      const alarm = ownerEm.create(AlarmDefinition, {
        user: ownerEm.getReference(User, owner.id),
        name: "History check",
        condition: { op: "EQ", field: "account.currency", value: "GBP" },
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      ownerEm.create(AlarmAccountAssignment, {
        alarm,
        account: ownerEm.getReference(Account, account.id),
      });
      await ownerEm.flush();
      await evaluateAlarm({ em: ownerEm, alarm, now: new Date(), jobsClient });
      alarmId = alarm.id;
    });

    const app = buildApp(orm, { jobsClient });
    const cookies = await login(app, "howner", "howner-password-1");

    const history = await request(app, {
      method: "GET",
      path: `/api/v1/alarms/${alarmId}/history`,
      cookies,
    });
    assert.equal(history.status, 200);
    const historyBody = history.body as {
      items: { result: boolean; new_state?: string }[];
      total: number;
    };
    assert.equal(historyBody.total, 1);
    assert.equal(historyBody.items[0]!.result, true);
    assert.equal(historyBody.items[0]!.new_state, "firing");

    const firings = await request(app, {
      method: "GET",
      path: `/api/v1/alarms/${alarmId}/firings`,
      cookies,
    });
    assert.equal(firings.status, 200);
    const firingsBody = firings.body as { items: { alarm_id: string }[]; total: number };
    assert.equal(firingsBody.total, 1);
    assert.equal(firingsBody.items[0]!.alarm_id, alarmId);
  } finally {
    await orm.close();
  }
});

test("createAlarm: notifier_ids not owned by caller -> 422 invalid_notifier_ids", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "nowner2", password: "nowner2-password-1" });
    const other = await makeUser(orm, { username: "nother2", password: "nother2-password-1" });
    const account = await seedAccount(orm, owner);

    const otherNotifierId = await withUserDek(
      orm.em.fork(),
      other.id,
      SECRET_KEY,
      async (ownerEm) => {
        const notifier = ownerEm.create(NotifierConfig, {
          user: ownerEm.getReference(User, other.id),
          name: "Other's notifier",
          type: "webhook",
          config: { url: "https://example.com/hook" },
          isEnabled: true,
        });
        await ownerEm.flush();
        return notifier.id;
      },
    );

    const app = buildApp(orm);
    const cookies = await login(app, "nowner2", "nowner2-password-1");
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/alarms",
      cookies,
      body: {
        name: "x",
        condition: { op: "IS_NOT_NULL", field: "account.id" },
        account_ids: [account.id],
        notifier_ids: [otherNotifierId],
      },
    });
    assert.equal(res.status, 422);
    assert.deepEqual(res.body, { detail: { error: "invalid_notifier_ids" } });
  } finally {
    await orm.close();
  }
});
