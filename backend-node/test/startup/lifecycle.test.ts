import assert from "node:assert/strict";
import test from "node:test";
import "reflect-metadata";

import { MikroORM } from "@mikro-orm/sqlite";

import { ALL_ENTITIES } from "../../src/entities/index.js";
import { ProviderConnection } from "../../src/entities/accounts.js";
import { SyncRun } from "../../src/entities/sync.js";
import { User } from "../../src/entities/users.js";
import { withUserDek } from "../../src/auth/dek.js";
import { createUser } from "../../src/domain/users.js";
import { healthProbe } from "../../src/startup/db.js";
import { sweepStaleSyncRuns } from "../../src/startup/stale-sync-sweep.js";
import { runStartupLifecycle } from "../../src/startup/index.js";

const SECRET_KEY = "test-secret-key-for-startup-tests";

async function makeOrm() {
  const orm = await MikroORM.init({
    dbName: ":memory:",
    entities: [...ALL_ENTITIES],
    discovery: { warnWhenNoEntities: false },
  });
  await orm.schema.create();
  return orm;
}

const HOUR_MS = 60 * 60 * 1000;

// Golden test case 15 (db-operation-inventory.md): stale-SyncRun startup sweep.
test("golden case 15: sweepStaleSyncRuns fails only running runs stuck for >2h; recent running runs and terminal runs are untouched", async () => {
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
    const connRef = em.getReference(ProviderConnection, connection.id);

    const now = new Date("2026-07-04T12:00:00Z");
    const staleStart = new Date(now.getTime() - 3 * HOUR_MS);
    const freshStart = new Date(now.getTime() - 30 * 60 * 1000);

    const staleRun = em.create(SyncRun, {
      providerConnection: connRef,
      status: "running",
      startedAt: staleStart,
    });
    const freshRun = em.create(SyncRun, {
      providerConnection: connRef,
      status: "running",
      startedAt: freshStart,
    });
    const successRun = em.create(SyncRun, {
      providerConnection: connRef,
      status: "success",
      startedAt: staleStart,
      completedAt: staleStart,
    });
    await em.flush();

    const swept = await sweepStaleSyncRuns(em, now);
    assert.equal(swept, 1);

    await em.refresh(staleRun);
    await em.refresh(freshRun);
    await em.refresh(successRun);

    assert.equal(staleRun.status, "failed");
    assert.equal(staleRun.errorCode, "interrupted");
    assert.ok(staleRun.completedAt);
    assert.equal(
      freshRun.status,
      "running",
      "a running sync started <2h ago must survive the sweep",
    );
    assert.equal(
      successRun.status,
      "success",
      "a terminal-status run is untouched regardless of age",
    );
  } finally {
    await orm.close();
  }
});

test("healthProbe: resolves true against a live connection", async () => {
  const orm = await makeOrm();
  try {
    assert.equal(await healthProbe(orm), true);
  } finally {
    await orm.close();
  }
});

test("runStartupLifecycle: sweeps stale runs, probes health, then bootstraps the superadmin -- in that order", async () => {
  const orm = await makeOrm();
  try {
    const result = await runStartupLifecycle({
      orm,
      secretKey: SECRET_KEY,
      adminEnv: { adminUsername: "admin", adminPassword: "bootstrap-pw12" },
    });

    assert.equal(result.staleSyncRunsSwept, 0, "no SyncRun rows exist yet on an empty DB");
    assert.equal(result.healthy, true);
    assert.equal(result.bootstrappedSuperadminUsername, "admin");

    const count = await orm.em.fork().count(User, {});
    assert.equal(count, 1);
  } finally {
    await orm.close();
  }
});

test("runStartupLifecycle: is a no-op bootstrap once a user already exists, and never throws for a missing admin env on a non-empty table", async () => {
  const orm = await makeOrm();
  try {
    const em = orm.em.fork();
    await createUser(
      em,
      { username: "existing", password: "pw123456", role: "regular" },
      SECRET_KEY,
    );

    const result = await runStartupLifecycle({
      orm,
      secretKey: SECRET_KEY,
      adminEnv: {},
    });

    assert.equal(result.bootstrappedSuperadminUsername, null);
    const count = await orm.em.fork().count(User, {});
    assert.equal(count, 1);
  } finally {
    await orm.close();
  }
});

test("runStartupLifecycle: propagates the fail-fast error when the users table is empty and admin env vars are missing", async () => {
  const orm = await makeOrm();
  try {
    await assert.rejects(
      () => runStartupLifecycle({ orm, secretKey: SECRET_KEY, adminEnv: {} }),
      /ADMIN_USERNAME and ADMIN_PASSWORD/,
    );
  } finally {
    await orm.close();
  }
});
