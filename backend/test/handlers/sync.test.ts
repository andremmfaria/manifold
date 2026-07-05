import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";
import type { MikroORM } from "@mikro-orm/core";

import { withUserDek } from "../../src/auth/dek.js";
import { ProviderConnection } from "../../src/entities/accounts.js";
import { SyncRun } from "../../src/entities/sync.js";
import { AccountAccess, User } from "../../src/entities/users.js";
import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

async function seedSyncRun(
  orm: MikroORM,
  owner: User,
  status: string,
): Promise<{ connectionId: string; syncRunId: string }> {
  const em = orm.em.fork();
  return withUserDek(em, owner.id, SECRET_KEY, async (ownerEm) => {
    const connection = ownerEm.create(ProviderConnection, {
      user: ownerEm.getReference(User, owner.id),
      providerType: "json",
      status: "active",
      authStatus: "connected",
    } as never);
    await ownerEm.flush();
    const run = ownerEm.create(SyncRun, { providerConnection: connection, status } as never);
    await ownerEm.flush();
    return { connectionId: connection.id, syncRunId: run.id };
  });
}

test("listSyncRuns: fans out across an AccountAccess grant", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "syncgranter", password: "syncgranter-pw-1" });
    const grantee = await makeUser(orm, { username: "syncgrantee", password: "syncgrantee-pw-1" });
    const unrelated = await makeUser(orm, { username: "syncunrel", password: "syncunrel-pw-1" });

    await seedSyncRun(orm, owner, "success");
    await seedSyncRun(orm, grantee, "queued");
    await seedSyncRun(orm, unrelated, "failed");

    const grantEm = orm.em.fork();
    grantEm.create(AccountAccess, {
      ownerUser: grantEm.getReference(User, owner.id),
      granteeUser: grantEm.getReference(User, grantee.id),
      resourceGroup: "connections",
      level: "R",
      grantedAt: new Date(),
    });
    await grantEm.flush();

    const app = buildApp(orm);
    const cookies = await login(app, "syncgrantee", "syncgrantee-pw-1");
    const res = await request(app, { method: "GET", path: "/api/v1/sync-runs", cookies });
    assert.equal(res.status, 200);
    const statuses = (res.body as { status: string }[]).map((r) => r.status).sort();
    assert.deepEqual(statuses, ["queued", "success"]);
  } finally {
    await orm.close();
  }
});

test("getSyncRun: a sync run outside the caller's scope 404s (not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "syncowner2", password: "syncowner2-pw-1" });
    const stranger = await makeUser(orm, {
      username: "syncstranger",
      password: "syncstranger-pw-1",
    });
    const seeded = await seedSyncRun(orm, owner, "success");

    const app = buildApp(orm);
    const cookies = await login(app, "syncstranger", "syncstranger-pw-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/sync-runs/${seeded.syncRunId}`,
      cookies,
    });
    assert.equal(res.status, 404);
    assert.deepEqual(res.body, { detail: { error: "not_found" } });
  } finally {
    await orm.close();
  }
});

test("getSyncRun: the owner can read their own sync run", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, { username: "syncowner3", password: "syncowner3-pw-1" });
    const seeded = await seedSyncRun(orm, owner, "running");

    const app = buildApp(orm);
    const cookies = await login(app, "syncowner3", "syncowner3-pw-1");
    const res = await request(app, {
      method: "GET",
      path: `/api/v1/sync-runs/${seeded.syncRunId}`,
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { id: string; status: string; provider_connection_id: string };
    assert.equal(body.id, seeded.syncRunId);
    assert.equal(body.status, "running");
    assert.equal(body.provider_connection_id, seeded.connectionId);
  } finally {
    await orm.close();
  }
});
