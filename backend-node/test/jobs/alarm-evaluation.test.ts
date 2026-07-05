import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { withUserDek } from "../../src/auth/dek.js";
import { createUser } from "../../src/domain/users.js";
import { AlarmAccountAssignment, AlarmDefinition, AlarmState } from "../../src/entities/alarms.js";
import { Account, ProviderConnection } from "../../src/entities/accounts.js";
import { Balance } from "../../src/entities/cards.js";
import { ALL_ENTITIES } from "../../src/entities/index.js";
import { User } from "../../src/entities/users.js";
import { evaluateAllActiveAlarms } from "../../src/jobs/alarm-evaluation.js";
import { NoopJobsClient } from "../../src/jobs/client.js";

const SECRET_KEY = "test-secret-key-for-alarm-evaluation-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [...ALL_ENTITIES],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

test("evaluateAllActiveAlarms: evaluates only status=active alarms, grouped and DEK-scoped per owner", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const alice = await createUser(
      em,
      { username: "alice", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );
    const bob = await createUser(
      em,
      { username: "bob", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );

    async function seedAlarm(userId: string, status: string, balance: string) {
      return withUserDek(em, userId, SECRET_KEY, async (ownerEm) => {
        const connection = ownerEm.create(ProviderConnection, {
          user: ownerEm.getReference(User, userId),
          providerType: "stub",
          status: "active",
          authStatus: "connected",
        });
        await ownerEm.flush();
        const account = ownerEm.create(Account, {
          user: ownerEm.getReference(User, userId),
          providerConnection: connection,
          providerAccountId: `acc-${userId}`,
          accountType: "current",
          currency: "GBP",
          isActive: true,
        });
        await ownerEm.flush();
        ownerEm.create(Balance, {
          account,
          current: balance,
          currency: "GBP",
          recordedAt: new Date(),
        });
        const alarm = ownerEm.create(AlarmDefinition, {
          user: ownerEm.getReference(User, userId),
          name: "Low balance",
          condition: { op: "LT", field: "account.balance", value: 100 },
          conditionVersion: 1,
          status,
          repeatCount: 1,
          forDurationMinutes: 0,
          cooldownMinutes: 60,
          notifyOnResolve: false,
        });
        await ownerEm.flush();
        ownerEm.create(AlarmAccountAssignment, { alarm, account });
        await ownerEm.flush();
        return alarm.id;
      });
    }

    const activeAlarmId = await seedAlarm(alice.id, "active", "50.00");
    const pausedAlarmId = await seedAlarm(bob.id, "paused", "50.00");

    const jobsClient = new NoopJobsClient();
    await evaluateAllActiveAlarms(em, SECRET_KEY, jobsClient);

    const activeState = await withUserDek(em, alice.id, SECRET_KEY, (ownerEm) =>
      ownerEm.findOne(AlarmState, { alarm: activeAlarmId }),
    );
    assert.ok(activeState !== null, "the active alarm was evaluated (has a state row)");

    const pausedState = await withUserDek(em, bob.id, SECRET_KEY, (ownerEm) =>
      ownerEm.findOne(AlarmState, { alarm: pausedAlarmId }),
    );
    assert.equal(pausedState, null, "a status!=active alarm must never be evaluated");
  } finally {
    await orm.close();
  }
});
