import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { makeOrm, makeUser, buildApp, request, SECRET_KEY } from "./test-helpers.js";
import { UserInvite } from "../../src/entities/invites.js";
import { User } from "../../src/entities/users.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

test("inviteUser: superadmin-gated -- a regular user gets 403", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "reg", password: "reg-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "reg", "reg-password-1");
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/admin/users/invite",
      cookies,
      body: { username: "newperson", email: "newperson@example.com" },
    });
    assert.equal(res.status, 403);
  } finally {
    await orm.close();
  }
});

test("inviteUser (Phase I.12): no email transport configured in this test env -- send fails deterministically, and the just-created user/invite are rolled back (not left orphaned)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const res = await request(app, {
      method: "POST",
      path: "/api/v1/admin/users/invite",
      cookies,
      body: { username: "invitee-http", email: "invitee-http@example.com" },
    });
    // No InstanceEmailSettings row + empty SMTP env fallback -- the real transport fails fast,
    // same deterministic-failure pattern as the existing testEmailSettings handler test.
    assert.equal(res.status, 500);

    const em = orm.em.fork();
    const orphanedUser = await em.findOne(User, { username: "invitee-http" });
    assert.equal(orphanedUser, null, "the user row must be rolled back on email-send failure");
    const orphanedInvite = await em.count(UserInvite, {});
    assert.equal(orphanedInvite, 0, "the invite row must be rolled back on email-send failure");

    // Retrying with the SAME username/email must not hit a stale ConflictError from the
    // rolled-back attempt.
    const retry = await request(app, {
      method: "POST",
      path: "/api/v1/admin/users/invite",
      cookies,
      body: { username: "invitee-http", email: "invitee-http@example.com" },
    });
    assert.equal(retry.status, 500); // still fails (same unreachable transport), but NOT 409.
  } finally {
    await orm.close();
  }
});

test("acceptInvite: the full HTTP flow -- accept with a valid token, then log in with the new password", async () => {
  const orm = await makeOrm();
  try {
    const { createInvite } = await import("../../src/domain/invites.js");
    await makeUser(orm, { username: "root2", password: "root2-password-1", isSuperadmin: true });
    const em = orm.em.fork();
    const admin = await em.findOneOrFail(User, { username: "root2" });
    const { rawToken } = await createInvite(
      em,
      { username: "acceptee", email: "acceptee@example.com" },
      admin.id,
      SECRET_KEY,
    );

    const app = buildApp(orm);
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/accept-invite",
      body: { token: rawToken, password: "invitee-chosen-password-1" },
    });
    assert.equal(res.status, 204, JSON.stringify(res.body));

    const loginRes = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "acceptee", password: "invitee-chosen-password-1" },
    });
    assert.equal(loginRes.status, 200, JSON.stringify(loginRes.body));
  } finally {
    await orm.close();
  }
});

test("acceptInvite: an unknown token 401s, no auth cookie required (public route)", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/accept-invite",
      body: { token: "totally-unknown-token", password: "some-password-1" },
    });
    assert.equal(res.status, 401);
  } finally {
    await orm.close();
  }
});
