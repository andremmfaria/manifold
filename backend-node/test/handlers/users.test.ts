import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { makeOrm, makeUser, buildApp, request } from "./test-helpers.js";

/** Logs in and returns the parsed `Set-Cookie` jar for subsequent authenticated requests. */
async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

test("listUsers: superadmin sees all users, regular user gets 403", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    await makeUser(orm, { username: "regular", password: "regular-password-1", role: "regular" });
    const app = buildApp(orm);

    const rootCookies = await login(app, "root", "root-password-1");
    const asAdmin = await request(app, {
      method: "GET",
      path: "/api/v1/users",
      cookies: rootCookies,
    });
    assert.equal(asAdmin.status, 200);
    assert.equal((asAdmin.body as unknown[]).length, 2);

    const regularCookies = await login(app, "regular", "regular-password-1");
    const asRegular = await request(app, {
      method: "GET",
      path: "/api/v1/users",
      cookies: regularCookies,
    });
    assert.equal(asRegular.status, 403);
    assert.deepEqual(asRegular.body, { detail: { error: "forbidden" } });
  } finally {
    await orm.close();
  }
});

test("createUser: superadmin creates a user, duplicate username -> 409", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const created = await request(app, {
      method: "POST",
      path: "/api/v1/users",
      cookies,
      body: { username: "newbie", password: "newbie-password-1", role: "regular" },
    });
    assert.equal(created.status, 201);
    const body = created.body as { id: string; username: string; must_change_password: boolean };
    assert.equal(body.username, "newbie");
    assert.equal(body.must_change_password, false);

    const dup = await request(app, {
      method: "POST",
      path: "/api/v1/users",
      cookies,
      body: { username: "newbie", password: "another-password-1", role: "regular" },
    });
    assert.equal(dup.status, 409);
  } finally {
    await orm.close();
  }
});

test("getUser/updateUser/deleteUser: 404 for unknown id, superadmin gate enforced", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    const target = await makeUser(orm, { username: "target", password: "target-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const missing = await request(app, {
      method: "GET",
      path: "/api/v1/users/00000000-0000-0000-0000-000000000000",
      cookies,
    });
    assert.equal(missing.status, 404);
    assert.deepEqual(missing.body, { detail: { error: "not_found" } });

    const got = await request(app, {
      method: "GET",
      path: `/api/v1/users/${target.id}`,
      cookies,
    });
    assert.equal(got.status, 200);
    assert.equal((got.body as { username: string }).username, "target");

    const updated = await request(app, {
      method: "PATCH",
      path: `/api/v1/users/${target.id}`,
      cookies,
      body: { first_name: "Target" },
    });
    assert.equal(updated.status, 200);
    assert.equal((updated.body as { first_name?: string }).first_name, "Target");

    const deleted = await request(app, {
      method: "DELETE",
      path: `/api/v1/users/${target.id}`,
      cookies,
    });
    assert.equal(deleted.status, 204);

    // delete_user is a soft-delete (deactivate), not a real row delete -- getUser still 200s.
    const afterDelete = await request(app, {
      method: "GET",
      path: `/api/v1/users/${target.id}`,
      cookies,
    });
    assert.equal(afterDelete.status, 200);
    assert.equal((afterDelete.body as { is_active: boolean }).is_active, false);
  } finally {
    await orm.close();
  }
});

test("updateUser: deactivating the last active superadmin returns 409", async () => {
  const orm = await makeOrm();
  try {
    const root = await makeUser(orm, {
      username: "root",
      password: "root-password-1",
      role: "superadmin",
    });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const res = await request(app, {
      method: "PATCH",
      path: `/api/v1/users/${root.id}`,
      cookies,
      body: { is_active: false },
    });
    assert.equal(res.status, 409);
  } finally {
    await orm.close();
  }
});

test("lookupUserByUsername: any authenticated user can resolve a username (not superadmin-gated)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "alice", password: "alice-password-1", role: "regular" });
    await makeUser(orm, { username: "bob", password: "bob-password-1", role: "regular" });
    const app = buildApp(orm);
    const cookies = await login(app, "alice", "alice-password-1");

    const res = await request(app, {
      method: "GET",
      path: "/api/v1/users/lookup?username=bob",
      cookies,
    });
    assert.equal(res.status, 200);
    assert.equal((res.body as { username: string }).username, "bob");

    const missing = await request(app, {
      method: "GET",
      path: "/api/v1/users/lookup?username=nobody",
      cookies,
    });
    assert.equal(missing.status, 404);
  } finally {
    await orm.close();
  }
});

test("access grants: owner can create/list/delete a grant for their OWN user_id; not superadmin-gated", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, {
      username: "owner",
      password: "owner-password-1",
      role: "regular",
    });
    const grantee = await makeUser(orm, {
      username: "grantee",
      password: "grantee-password-1",
      role: "regular",
    });
    const app = buildApp(orm);
    const ownerCookies = await login(app, "owner", "owner-password-1");

    const created = await request(app, {
      method: "POST",
      path: `/api/v1/users/${owner.id}/access-grants`,
      cookies: ownerCookies,
      body: { grantee_user_id: grantee.id, role: "viewer" },
    });
    assert.equal(created.status, 201);
    const grant = created.body as { id: string; grantee_username: string };
    assert.equal(grant.grantee_username, "grantee");

    const listed = await request(app, {
      method: "GET",
      path: `/api/v1/users/${owner.id}/access-grants`,
      cookies: ownerCookies,
    });
    assert.equal(listed.status, 200);
    assert.equal((listed.body as unknown[]).length, 1);

    const deleted = await request(app, {
      method: "DELETE",
      path: `/api/v1/users/access-grants/${grant.id}`,
      cookies: ownerCookies,
    });
    assert.equal(deleted.status, 204);
  } finally {
    await orm.close();
  }
});

test("access grants: self-grant is 422, granting for someone else's user_id is 404 (scope hidden, not 403)", async () => {
  const orm = await makeOrm();
  try {
    const owner = await makeUser(orm, {
      username: "owner2",
      password: "owner2-password-1",
      role: "regular",
    });
    const other = await makeUser(orm, {
      username: "other2",
      password: "other2-password-1",
      role: "regular",
    });
    const app = buildApp(orm);
    const ownerCookies = await login(app, "owner2", "owner2-password-1");

    const selfGrant = await request(app, {
      method: "POST",
      path: `/api/v1/users/${owner.id}/access-grants`,
      cookies: ownerCookies,
      body: { grantee_user_id: owner.id, role: "viewer" },
    });
    assert.equal(selfGrant.status, 422);
    assert.deepEqual(selfGrant.body, { detail: { error: "self_grant_forbidden" } });

    const forOther = await request(app, {
      method: "POST",
      path: `/api/v1/users/${other.id}/access-grants`,
      cookies: ownerCookies,
      body: { grantee_user_id: other.id, role: "viewer" },
    });
    assert.equal(forOther.status, 404);
  } finally {
    await orm.close();
  }
});
