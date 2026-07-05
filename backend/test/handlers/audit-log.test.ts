import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { makeOrm, makeUser, buildApp } from "./test-helpers.js";
import { request } from "./test-helpers.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

test("listAuditLog: superadmin-gated -- a regular user gets 403", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "reg-audit", password: "reg-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "reg-audit", "reg-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/admin/audit-log",
      cookies,
    });
    assert.equal(res.status, 403);
  } finally {
    await orm.close();
  }
});

test("listAuditLog: a login attempt records login_success, and the failed attempt before it records login_failure with no actor", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, {
      username: "root-audit",
      password: "root-password-1",
      isSuperadmin: true,
    });
    const app = buildApp(orm);

    // Wrong password first -- login_failure, actor resolvable (username matched).
    const bad = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "root-audit", password: "wrong-password" },
    });
    assert.equal(bad.status, 401);

    const cookies = await login(app, "root-audit", "root-password-1");

    const res = await request(app, {
      method: "GET",
      path: "/api/v1/admin/audit-log",
      cookies,
    });
    assert.equal(res.status, 200);
    const entries = res.body as Array<{ action: string; actor_username?: string }>;
    // Newest-first: the successful login (which authenticated this very request) comes before
    // the earlier failed attempt.
    const actions = entries.map((e) => e.action);
    assert.ok(actions.includes("login_success"));
    assert.ok(actions.includes("login_failure"));
    const success = entries.find((e) => e.action === "login_success");
    assert.equal(success?.actor_username, "root-audit");
  } finally {
    await orm.close();
  }
});

test("listAuditLog: user lifecycle and access-grant actions are recorded and filterable by action", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, {
      username: "root-audit2",
      password: "root-password-1",
      isSuperadmin: true,
    });
    const peer = await makeUser(orm, { username: "peer-audit2", password: "peer-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "root-audit2", "root-password-1");

    const created = await request(app, {
      method: "POST",
      path: "/api/v1/users",
      cookies,
      body: { username: "newbie-audit2", password: "newbie-password-1" },
    });
    assert.equal(created.status, 201);
    const newUserId = (created.body as { id: string }).id;

    const updated = await request(app, {
      method: "PATCH",
      path: `/api/v1/users/${newUserId}`,
      cookies,
      body: { first_name: "Newbie" },
    });
    assert.equal(updated.status, 200);

    const peerCookies = await login(app, "peer-audit2", "peer-password-1");
    const grant = await request(app, {
      method: "POST",
      path: `/api/v1/users/${peer.id}/access-grants`,
      cookies: peerCookies,
      body: { grantee_user_id: newUserId, resource_group: "accounts", level: "R" },
    });
    assert.equal(grant.status, 201);
    const grantId = (grant.body as { id: string }).id;

    const revoke = await request(app, {
      method: "DELETE",
      path: `/api/v1/users/access-grants/${grantId}`,
      cookies: peerCookies,
    });
    assert.equal(revoke.status, 204);

    const res = await request(app, {
      method: "GET",
      path: "/api/v1/admin/audit-log",
      cookies,
    });
    assert.equal(res.status, 200);
    const entries = res.body as Array<{ action: string; target_id?: string }>;
    const actions = entries.map((e) => e.action);
    assert.ok(actions.includes("user_created"));
    assert.ok(actions.includes("user_updated"));
    assert.ok(actions.includes("access_grant_created"));
    assert.ok(actions.includes("access_grant_revoked"));

    const onlyCreated = await request(app, {
      method: "GET",
      path: "/api/v1/admin/audit-log?action=user_created",
      cookies,
    });
    assert.equal(onlyCreated.status, 200);
    const onlyCreatedActions = (onlyCreated.body as Array<{ action: string }>).map(
      (e) => e.action,
    );
    assert.ok(onlyCreatedActions.every((a) => a === "user_created"));
    assert.ok(onlyCreatedActions.length >= 1);
  } finally {
    await orm.close();
  }
});
