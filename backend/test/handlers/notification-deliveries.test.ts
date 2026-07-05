import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { withUserDek } from "../../src/auth/dek.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import {
  AlarmAccountAssignment,
  AlarmDefinition,
  AlarmFiringEvent,
  NotificationDelivery,
  NotifierConfig,
} from "../../src/entities/alarms.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

/**
 * Phase F1 `notification-deliveries` handler tests -- port of `api/notification_deliveries.py`'s 2
 * read-only operations. Covers the coalesce-across-two-nullable-FKs owner derivation (a delivery
 * tied to an alarm firing event is owned by the ALARM's owner; a delivery with no firing event
 * falls back to its own direct `user_id`, e.g. a system-level notification), scope fan-out via
 * `AccountAccess`, and the `alarm_id`/`notifier_id` query filters.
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

async function seedAlarmDeliveryFor(
  orm: Awaited<ReturnType<typeof makeOrm>>,
  owner: User,
): Promise<{ deliveryId: string; alarmId: string; notifierId: string }> {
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
      currency: "GBP",
      isActive: true,
    } as never);
    const notifier = ownerEm.create(NotifierConfig, {
      user: ownerEm.getReference(User, owner.id),
      name: "Email",
      type: "email",
      config: { to_address: "owner@example.com" },
      isEnabled: true,
    });
    const alarm = ownerEm.create(AlarmDefinition, {
      user: ownerEm.getReference(User, owner.id),
      name: "Alarm",
      condition: { op: "IS_NOT_NULL", field: "account.id" },
      conditionVersion: 1,
      status: "active",
      repeatCount: 1,
      forDurationMinutes: 0,
      cooldownMinutes: 60,
      notifyOnResolve: false,
    });
    await ownerEm.flush();
    ownerEm.create(AlarmAccountAssignment, { alarm, account });
    const firingEvent = ownerEm.create(AlarmFiringEvent, {
      alarm,
      firedAt: new Date(),
      explanation: "test firing",
      notificationsSent: 1,
    });
    await ownerEm.flush();
    const delivery = ownerEm.create(NotificationDelivery, {
      alarmFiringEvent: firingEvent,
      notifier,
      notificationType: "alarm_firing",
      status: "sent",
      attemptCount: 1,
      renderedSubject: "Alarm fired",
      renderedBody: "Body",
    });
    await ownerEm.flush();
    return { deliveryId: delivery.id, alarmId: alarm.id, notifierId: notifier.id };
  });
}

test("getNotificationDelivery: owner derived via alarm_firing_event -> alarm_definition; a stranger 404s", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "ndowner", password: "ndowner-password-1" });
    const stranger = await makeUser(orm, {
      username: "ndstranger",
      password: "ndstranger-password-1",
    });
    const { deliveryId } = await seedAlarmDeliveryFor(orm, owner);

    const app = buildApp(orm);
    const ownerCookies = await login(app, "ndowner", "ndowner-password-1");
    const ok = await request(app, {
      method: "GET",
      path: `/api/v1/notification-deliveries/${deliveryId}`,
      cookies: ownerCookies,
    });
    assert.equal(ok.status, 200);
    const body = ok.body as Record<string, unknown>;
    assert.equal(body.id, deliveryId);
    assert.equal(body.status, "sent");
    assert.equal(body.rendered_subject, "Alarm fired");
    // Contract drops request_payload/response_detail from the wire (matches the Python pydantic
    // schema, which declares neither field even though the handler dict includes them).
    assert.equal("request_payload" in body, false);
    assert.equal("response_detail" in body, false);

    const strangerCookies = await login(app, "ndstranger", "ndstranger-password-1");
    const forbidden = await request(app, {
      method: "GET",
      path: `/api/v1/notification-deliveries/${deliveryId}`,
      cookies: strangerCookies,
    });
    assert.equal(forbidden.status, 404);
    assert.deepEqual(forbidden.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("listNotificationDeliveries: scoped fan-out via AccountAccess grant, filterable by alarm_id/notifier_id", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "ndlowner", password: "ndlowner-password-1" });
    const grantee = await makeUser(orm, {
      username: "ndlgrantee",
      password: "ndlgrantee-password-1",
    });
    const unrelated = await makeUser(orm, {
      username: "ndlunrelated",
      password: "ndlunrelated-password-1",
    });
    const { deliveryId, alarmId, notifierId } = await seedAlarmDeliveryFor(orm, owner);
    await seedAlarmDeliveryFor(orm, unrelated);

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "notifiers",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "ndlgrantee", "ndlgrantee-password-1");

    const all = await request(app, {
      method: "GET",
      path: "/api/v1/notification-deliveries",
      cookies,
    });
    assert.equal(all.status, 200);
    const allBody = all.body as { items: { id: string }[]; total: number };
    assert.equal(allBody.total, 1);
    assert.equal(allBody.items[0]!.id, deliveryId);

    const byAlarm = await request(app, {
      method: "GET",
      path: `/api/v1/notification-deliveries?alarm_id=${alarmId}`,
      cookies,
    });
    assert.equal((byAlarm.body as { total: number }).total, 1);

    const byOtherNotifier = await request(app, {
      method: "GET",
      path: `/api/v1/notification-deliveries?notifier_id=${crypto.randomUUID()}`,
      cookies,
    });
    assert.equal((byOtherNotifier.body as { total: number }).total, 0);

    const byNotifier = await request(app, {
      method: "GET",
      path: `/api/v1/notification-deliveries?notifier_id=${notifierId}`,
      cookies,
    });
    assert.equal((byNotifier.body as { total: number }).total, 1);
  } finally {
    await orm.close();
  }
});
