import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { withUserDek } from "../../src/auth/dek.js";
import { createUser } from "../../src/domain/users.js";
import { Account, AccountIdentity, ProviderConnection } from "../../src/entities/accounts.js";
import {
  AlarmEvaluationResult,
  AlarmDefinition,
  NotificationDelivery,
} from "../../src/entities/alarms.js";
import { Event } from "../../src/entities/events.js";
import { OAuthState } from "../../src/entities/oauth.js";
import { SyncRun } from "../../src/entities/sync.js";
import { User } from "../../src/entities/users.js";
import { runDataRetentionJobs } from "../../src/jobs/retention.js";

const SECRET_KEY = "test-secret-key-for-retention-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [
      User,
      ProviderConnection,
      Account,
      AccountIdentity,
      AlarmDefinition,
      AlarmEvaluationResult,
      NotificationDelivery,
      Event,
      OAuthState,
      SyncRun,
    ],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

const DAY_MS = 24 * 60 * 60 * 1000;

// Golden test case 14 (db-operation-inventory.md): retention cutoffs + the NEW running-sync
// protection (the confirmed-fixed `status != "in_progress"` no-op filter -- see retention.ts's
// own doc comment).
test("golden case 14: sync_runs retention deletes only old, non-active rows -- queued/running are protected regardless of age", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "alice", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const connection = await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const conn = ownerEm.create(ProviderConnection, {
        user: ownerEm.getReference(User, user.id),
        providerType: "stub",
        status: "active",
        authStatus: "connected",
      });
      await ownerEm.flush();
      return conn;
    });

    const now = new Date("2026-07-04T00:00:00Z");
    const old = new Date(now.getTime() - 200 * DAY_MS);
    const recent = new Date(now.getTime() - 5 * DAY_MS);

    const connectionRef = em.getReference(ProviderConnection, connection.id);
    const seedRun = (status: string, createdAt: Date) =>
      em.create(SyncRun, { providerConnection: connectionRef, status, createdAt });

    seedRun("success", old); // old + terminal -> deleted
    seedRun("failed", old); // old + terminal -> deleted
    seedRun("queued", old); // old but ACTIVE -> must survive (the fixed behavior)
    seedRun("running", old); // old but ACTIVE -> must survive (the fixed behavior)
    seedRun("success", recent); // recent -> survives regardless of status
    await em.flush();

    const result = await runDataRetentionJobs(
      em,
      {
        syncRunRetentionDays: 90,
        notificationDeliveryRetentionDays: 0,
        alarmEvaluationRetentionDays: 0,
        eventRetentionDays: 0,
      },
      now,
    );

    assert.equal(result.sync_runs, 2, "only the two old terminal-status rows are deleted");
    const remaining = await em.fork().find(SyncRun, {}, { orderBy: { createdAt: "asc" } });
    const statuses = remaining.map((r) => r.status).sort();
    assert.deepEqual(statuses, ["queued", "running", "success"]);
  } finally {
    await orm.close();
  }
});

test("golden case 14: notification_deliveries/alarm_evaluation_results/predicted events use their own cutoffs; abandoned OAuthStates purge regardless of retention-day settings", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const user = await createUser(
      em,
      { username: "bob", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    await em.flush();

    const now = new Date("2026-07-04T00:00:00Z");
    const old = new Date(now.getTime() - 100 * DAY_MS);
    const veryOld = new Date(now.getTime() - 400 * DAY_MS);
    const recent = new Date(now.getTime() - 1 * DAY_MS);

    // Event.payload is EncryptedJSONType and required (non-nullable) -- creating it needs an
    // active DEK context; every other entity seeded here has only nullable encrypted columns
    // (left unset -> NULL -> no decrypt needed), so wrapping the whole seed batch is simplest.
    await withUserDek(em, user.id, SECRET_KEY, async (ownerEm) => {
      const userRef = ownerEm.getReference(User, user.id);
      ownerEm.create(NotificationDelivery, {
        notificationType: "alarm_firing",
        status: "delivered",
        attemptCount: 1,
        createdAt: old,
      });
      ownerEm.create(NotificationDelivery, {
        notificationType: "alarm_firing",
        status: "delivered",
        attemptCount: 1,
        createdAt: recent,
      });

      const alarm = ownerEm.create(AlarmDefinition, {
        user: userRef,
        name: "Retention test alarm",
        condition: {},
        conditionVersion: 1,
        status: "active",
        repeatCount: 1,
        forDurationMinutes: 0,
        cooldownMinutes: 60,
        notifyOnResolve: false,
      });
      ownerEm.create(AlarmEvaluationResult, {
        alarm,
        evaluatedAt: old,
        result: true,
        createdAt: old,
      } as never);

      ownerEm.create(Event, {
        eventType: "recurrence_predicted",
        sourceType: "predicted",
        user: userRef,
        payload: {},
        occurredAt: veryOld,
        recordedAt: veryOld,
      });
      ownerEm.create(Event, {
        eventType: "transaction_detected",
        sourceType: "observed",
        user: userRef,
        payload: {},
        occurredAt: veryOld,
        recordedAt: old,
      });

      // Abandoned first-connect state: connection is null and already expired.
      ownerEm.create(OAuthState, {
        state: "abandoned-state",
        providerType: "truelayer",
        connection: null,
        user: userRef,
        expiresAt: new Date(now.getTime() - DAY_MS),
      });
      // Not-yet-expired first-connect state -- must survive.
      ownerEm.create(OAuthState, {
        state: "still-pending-state",
        providerType: "truelayer",
        connection: null,
        user: userRef,
        expiresAt: new Date(now.getTime() + DAY_MS),
      });
      await ownerEm.flush();
    });

    const result = await runDataRetentionJobs(
      em,
      {
        syncRunRetentionDays: 0,
        notificationDeliveryRetentionDays: 90,
        alarmEvaluationRetentionDays: 30,
        eventRetentionDays: 365,
      },
      now,
    );

    assert.equal(result.notification_deliveries, 1);
    assert.equal(result.alarm_evaluation_results, 1);
    assert.equal(
      result.predicted_events,
      1,
      "only source_type=predicted counts, observed events are untouched",
    );
    assert.equal(result.abandoned_oauth_states, 1);

    assert.equal(await em.fork().count(Event, {}), 1, "the observed event survives untouched");
    assert.equal(
      await em.fork().count(OAuthState, {}),
      1,
      "the not-yet-expired pending state survives",
    );
  } finally {
    await orm.close();
  }
});
