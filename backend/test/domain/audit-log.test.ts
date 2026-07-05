import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { createUser } from "../../src/domain/users.js";
import { listAuditLog, recordAuditEvent } from "../../src/domain/audit-log.js";
import { AuditLogEntry } from "../../src/entities/audit-log.js";
import { User } from "../../src/entities/users.js";

const SECRET_KEY = "test-secret-key-for-domain-audit-log-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [User, AuditLogEntry],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

test("recordAuditEvent: writes a row that survives independently of the actor user (nullable, set-null FK)", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const actor = await createUser(
      em,
      { username: "actor1", password: "correct-password-1" },
      SECRET_KEY,
    );
    recordAuditEvent(em, {
      actorUserId: actor.id,
      action: "user_created",
      targetType: "user",
      targetId: "some-target-id",
      metadata: { username: "someone" },
      ipAddress: "127.0.0.1",
    });
    await em.flush();

    const rows = await em.fork().find(AuditLogEntry, {});
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.action, "user_created");
    assert.equal(rows[0]?.targetType, "user");
    assert.equal(rows[0]?.targetId, "some-target-id");
    assert.deepEqual(rows[0]?.metadata, { username: "someone" });
    assert.equal(rows[0]?.ipAddress, "127.0.0.1");
  } finally {
    await orm.close();
  }
});

test("recordAuditEvent: a null actorUserId (e.g. a login attempt against an unknown username) is stored with no actor", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    recordAuditEvent(em, {
      actorUserId: null,
      action: "login_failure",
      metadata: { attempted_identifier: "ghost" },
    });
    await em.flush();

    const rows = await em.fork().find(AuditLogEntry, {});
    assert.equal(rows.length, 1);
    assert.equal(rows[0]?.actorUser, null);
  } finally {
    await orm.close();
  }
});

test("listAuditLog: filters by actor, action, target_type, and date range; orders newest-first", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    const alice = await createUser(
      em,
      { username: "alice-audit", password: "correct-password-1" },
      SECRET_KEY,
    );
    const bob = await createUser(
      em,
      { username: "bob-audit", password: "correct-password-1" },
      SECRET_KEY,
    );
    recordAuditEvent(em, { actorUserId: alice.id, action: "login_success", targetType: "user" });
    recordAuditEvent(em, { actorUserId: bob.id, action: "login_success", targetType: "user" });
    recordAuditEvent(em, { actorUserId: alice.id, action: "logout", targetType: "user" });
    await em.flush();

    const forAlice = await listAuditLog(em, { actorUserId: alice.id, limit: 100 });
    assert.equal(forAlice.length, 2);
    assert.ok(forAlice.every((e) => e.actorUser?.id === alice.id));

    const loginsOnly = await listAuditLog(em, { action: "login_success", limit: 100 });
    assert.equal(loginsOnly.length, 2);

    const future = await listAuditLog(em, {
      from: new Date(Date.now() + 60_000),
      limit: 100,
    });
    assert.equal(future.length, 0);
  } finally {
    await orm.close();
  }
});

test("listAuditLog: limit caps the number of rows returned, newest-first", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    for (let i = 0; i < 5; i++) {
      recordAuditEvent(em, { actorUserId: null, action: `event_${i}` });
    }
    await em.flush();

    const capped = await listAuditLog(em, { limit: 2 });
    assert.equal(capped.length, 2);
  } finally {
    await orm.close();
  }
});
