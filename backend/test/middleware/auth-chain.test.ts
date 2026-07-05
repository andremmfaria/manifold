import assert from "node:assert/strict";
import test from "node:test";

import { decryptBytes, dekMasterKey } from "../../src/crypto/encryption.js";
import { PUBLIC_ROUTES, isPublicRoute } from "../../src/middleware/auth.js";
import {
  SECRET_KEY,
  buildTestApp,
  makeOrm,
  makeUser,
  requestJson,
  signTestAccessToken,
} from "./test-helpers.js";

// ---------------------------------------------------------------------------
// Public-route allowlist (plan §8 Phase F0 task 2 / acceptance: "exactly matches the 5 routes")
// ---------------------------------------------------------------------------

test("PUBLIC_ROUTES contains exactly the 6 Python-parity routes plus Phase I.12's accept-invite plus Phase I.4's 4 pre-session 2FA routes (11 total), no more, no fewer", () => {
  assert.equal(PUBLIC_ROUTES.length, 11);
  assert.ok(isPublicRoute("POST", "/api/v1/auth/login"));
  assert.ok(isPublicRoute("POST", "/api/v1/auth/logout"));
  assert.ok(isPublicRoute("POST", "/api/v1/auth/refresh"));
  assert.ok(isPublicRoute("GET", "/api/v1/providers/truelayer/callback"));
  assert.ok(isPublicRoute("POST", "/api/v1/email/webhooks/ses"));
  assert.ok(isPublicRoute("GET", "/health"));
  assert.ok(isPublicRoute("POST", "/api/v1/auth/accept-invite"));
  assert.ok(isPublicRoute("POST", "/api/v1/auth/2fa/verify"));
  assert.ok(isPublicRoute("POST", "/api/v1/auth/2fa/recovery"));
  assert.ok(isPublicRoute("POST", "/api/v1/auth/webauthn/authenticate/options"));
  assert.ok(isPublicRoute("POST", "/api/v1/auth/webauthn/authenticate/verify"));
  // Health lives bare, NOT under /api/v1 (main.py mounts it directly on the app, every other
  // router is mounted under /api/v1/...) -- a wrong prefix here would silently gate it.
  assert.equal(isPublicRoute("GET", "/api/v1/health"), false);
  // No 12th route: a sibling method/path must NOT be silently exempted.
  assert.equal(isPublicRoute("GET", "/api/v1/auth/login"), false);
  assert.equal(isPublicRoute("DELETE", "/api/v1/auth/login"), false);
  assert.equal(isPublicRoute("GET", "/api/v1/users"), false);
  assert.equal(isPublicRoute("GET", "/api/v1/auth/accept-invite"), false);
  // Authenticated 2FA-management ops (register/enroll/confirm/disable/etc.) must NOT be exempted
  // -- only the 4 pre-session verify/options ops above are public.
  assert.equal(isPublicRoute("POST", "/api/v1/auth/2fa/totp/enroll"), false);
  assert.equal(isPublicRoute("POST", "/api/v1/auth/webauthn/register/options"), false);
});

test("public routes never run the auth chain, even with no token at all", async () => {
  const orm = await makeOrm();
  try {
    const app = buildTestApp(orm);
    for (const req of [
      { method: "GET", path: "/health" },
      { method: "POST", path: "/api/v1/auth/login" },
      { method: "POST", path: "/api/v1/auth/logout" },
      { method: "POST", path: "/api/v1/auth/refresh" },
      { method: "GET", path: "/api/v1/providers/truelayer/callback" },
      { method: "POST", path: "/api/v1/email/webhooks/ses" },
    ]) {
      const res = await requestJson(app, req);
      assert.equal(res.status, 200, `${req.method} ${req.path} should be public`);
    }
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// 401 before the handler body executes -- verified per protected resource group, not one route.
// ---------------------------------------------------------------------------

test("protected routes across different resource groups all 401 without a token", async () => {
  const orm = await makeOrm();
  try {
    const app = buildTestApp(orm);
    for (const req of [
      { method: "GET", path: "/api/v1/accounts" },
      { method: "GET", path: "/api/v1/users" },
      { method: "GET", path: "/api/v1/admin/jobs" },
      { method: "GET", path: "/api/v1/auth/me" },
    ]) {
      const res = await requestJson(app, req);
      assert.equal(res.status, 401, `${req.method} ${req.path} should 401`);
      assert.deepEqual(res.body, { detail: { error: "unauthorized" } });
    }
  } finally {
    await orm.close();
  }
});

test("a malformed/garbage bearer token 401s the same way as no token", async () => {
  const orm = await makeOrm();
  try {
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/accounts",
      bearer: "not-a-real-jwt",
    });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { detail: { error: "unauthorized" } });
  } finally {
    await orm.close();
  }
});

test("a token for a deactivated user 401s (matches deps.py: `not user.is_active`)", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const em = orm.em.fork();
    const managed = await em.findOneOrFail((await import("../../src/entities/users.js")).User, {
      id: user.id,
    });
    managed.isActive = false;
    await em.flush();

    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/accounts",
      bearer: token,
    });
    assert.equal(res.status, 401);
  } finally {
    await orm.close();
  }
});

test("a valid token grants access and opens the caller's own DEK context (bearer header)", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/_test/read-dek",
      bearer: token,
    });
    assert.equal(res.status, 200);
    const expectedDek = decryptBytes(user.encryptedDek, dekMasterKey(SECRET_KEY));
    assert.equal((res.body as { dekHex: string }).dekHex, expectedDek.toString("hex"));
  } finally {
    await orm.close();
  }
});

test("a valid token via the access_token cookie also works (cookie takes priority)", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm);
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/accounts",
      cookies: { access_token: token },
    });
    assert.equal(res.status, 200);
    assert.equal((res.body as { userId: string }).userId, user.id);
  } finally {
    await orm.close();
  }
});

// ---------------------------------------------------------------------------
// must_change_password gate + bypass (plan acceptance + this port's documented 2-route bypass)
// ---------------------------------------------------------------------------

test("must_change_password=true 403s a normal protected route", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { mustChangePassword: true });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/accounts",
      bearer: token,
    });
    assert.equal(res.status, 403);
    assert.deepEqual(res.body, { detail: { error: "password_change_required" } });
  } finally {
    await orm.close();
  }
});

test("must_change_password=true still allows GET /auth/me (ground-truth: get_current_user_allow_password_change)", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { mustChangePassword: true });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      bearer: token,
    });
    assert.equal(res.status, 200);
  } finally {
    await orm.close();
  }
});

test("must_change_password=true still allows PATCH /auth/me/password", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { mustChangePassword: true });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "PATCH",
      path: "/api/v1/auth/me/password",
      bearer: token,
      body: {},
    });
    assert.equal(res.status, 204);
  } finally {
    await orm.close();
  }
});

test("must_change_password=false never triggers the gate", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { mustChangePassword: false });
    const token = await signTestAccessToken({ sub: user.id, isSuperadmin: user.isSuperadmin });
    const app = buildTestApp(orm);
    const res = await requestJson(app, {
      method: "GET",
      path: "/api/v1/accounts",
      bearer: token,
    });
    assert.equal(res.status, 200);
  } finally {
    await orm.close();
  }
});
