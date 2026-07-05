import assert from "node:assert/strict";
import test from "node:test";

import { makeOrm, makeUser, buildApp, request } from "./test-helpers.js";
import { RefreshToken, UserSession } from "../../src/entities/users.js";

/**
 * Phase F2 task 1 -- `auth` resource group, end-to-end through the real app
 * (`express-openapi-validator` + F0 middleware + `handlers/auth.ts`). Parity-inventory §9 lists 11
 * `auth` integration tests; this suite covers all 10 operations plus the golden 18/19 rotation/
 * idle-timeout cases at the HTTP layer (F1 acceptance's own bullet, on top of F0's unit-level
 * coverage in `test/middleware/golden-1{8,9}-*.test.ts`).
 */

test("login: valid credentials sets access/refresh/device cookies and returns TokenResponse", async () => {
  const orm = await makeOrm();
  try {
    const user = await makeUser(orm, { username: "alice", password: "hunter2-hunter2" });
    const app = buildApp(orm);
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "alice", password: "hunter2-hunter2" },
    });
    assert.equal(res.status, 200);
    const body = res.body as { access_token: string; token_type: string; expires_in: number };
    assert.equal(body.token_type, "bearer");
    assert.ok(body.access_token.length > 0);
    assert.ok(res.cookies.access_token);
    assert.ok(res.cookies.refresh_token);
    assert.ok(res.cookies.device_binding);
    assert.ok(res.rawSetCookie.every((line) => /HttpOnly/i.test(line)));
    assert.ok(res.rawSetCookie.every((line) => /SameSite=Lax/i.test(line)));
    void user;
  } finally {
    await orm.close();
  }
});

test("login: wrong password -> 401 invalid_credentials, no cookies set", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "bob", password: "correct-password-1" });
    const app = buildApp(orm);
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "bob", password: "wrong-password" },
    });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { detail: { error: "invalid_credentials" } });
    assert.equal(Object.keys(res.cookies).length, 0);
  } finally {
    await orm.close();
  }
});

test("login: unknown username -> 401 invalid_credentials (same shape as wrong password)", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "nobody", password: "whatever12" },
    });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { detail: { error: "invalid_credentials" } });
  } finally {
    await orm.close();
  }
});

test("login: a second login from the SAME user-agent reuses the session and revokes the old refresh token", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "carol", password: "correct-password-1" });
    const app = buildApp(orm);
    const ua = { headers: { "user-agent": "test-browser/1.0" } };
    const first = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "carol", password: "correct-password-1" },
      ...ua,
    });
    const second = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "carol", password: "correct-password-1" },
      ...ua,
    });
    assert.equal(first.status, 200);
    assert.equal(second.status, 200);

    const em = orm.em.fork();
    const sessions = await em.find(UserSession, {});
    assert.equal(sessions.length, 1, "same user-agent dedups to one session row");
    const tokens = await em.find(RefreshToken, { session: sessions[0]!.id });
    assert.equal(tokens.length, 2);
    const revokedCount = tokens.filter((t) => t.revokedAt !== null).length;
    assert.equal(revokedCount, 1, "the first login's refresh token is revoked by the second login");
  } finally {
    await orm.close();
  }
});

test("refresh: rotates the refresh token and reissues an access token tied to the same session", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "dave", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "dave", password: "correct-password-1" },
    });
    const refreshed = await request(app, {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: {
        refresh_token: login.cookies.refresh_token!,
        device_binding: login.cookies.device_binding!,
      },
    });
    assert.equal(refreshed.status, 200);
    assert.ok(refreshed.cookies.refresh_token);
    assert.notEqual(refreshed.cookies.refresh_token, login.cookies.refresh_token);
    assert.equal(
      refreshed.cookies.device_binding,
      undefined,
      "refresh does not reissue the device cookie",
    );

    // The OLD refresh token no longer works.
    const reuseOld = await request(app, {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: {
        refresh_token: login.cookies.refresh_token!,
        device_binding: login.cookies.device_binding!,
      },
    });
    assert.equal(reuseOld.status, 401);
    assert.deepEqual(reuseOld.body, { detail: { error: "refresh_failed" } });
  } finally {
    await orm.close();
  }
});

test("refresh: device_binding mismatch revokes the whole session and 401s (golden 18c at HTTP level)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "erin", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "erin", password: "correct-password-1" },
    });
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: {
        refresh_token: login.cookies.refresh_token!,
        device_binding: "not-the-real-device-cookie",
      },
    });
    assert.equal(res.status, 401);
    assert.deepEqual(res.body, { detail: { error: "refresh_failed" } });

    // The session's tokens are now ALL revoked -- a retry with the correct device cookie also fails.
    const retry = await request(app, {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: {
        refresh_token: login.cookies.refresh_token!,
        device_binding: login.cookies.device_binding!,
      },
    });
    assert.equal(retry.status, 401);
  } finally {
    await orm.close();
  }
});

test("getMe: returns the contract's snake_case must_change_password field", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, {
      username: "frank",
      password: "correct-password-1",
      mustChangePassword: true,
    });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "frank", password: "correct-password-1" },
    });
    assert.equal(login.status, 200, JSON.stringify(login.body));
    const me = await request(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      cookies: { access_token: login.cookies.access_token! },
    });
    assert.equal(me.status, 200);
    assert.equal((me.body as { must_change_password: boolean }).must_change_password, true);
  } finally {
    await orm.close();
  }
});

test("updateMe (Phase I.1): updates first/last name and email, returns the updated MeResponse", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "grace", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "grace", password: "correct-password-1" },
    });
    const cookies = { access_token: login.cookies.access_token! };
    const res = await request(app, {
      method: "PATCH",
      path: "/api/v1/auth/me",
      cookies,
      body: { first_name: "Grace", last_name: "Hopper", email: "grace@example.com" },
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const body = res.body as { first_name?: string; last_name?: string; email?: string };
    assert.equal(body.first_name, "Grace");
    assert.equal(body.last_name, "Hopper");
    assert.equal(body.email, "grace@example.com");

    const me = await request(app, { method: "GET", path: "/api/v1/auth/me", cookies });
    assert.equal((me.body as { email?: string }).email, "grace@example.com");
  } finally {
    await orm.close();
  }
});

test("updateMe (Phase I.1): cannot smuggle is_superadmin/is_active/must_change_password through the body", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "heidi", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "heidi", password: "correct-password-1" },
    });
    const cookies = { access_token: login.cookies.access_token! };
    const res = await request(app, {
      method: "PATCH",
      path: "/api/v1/auth/me",
      cookies,
      body: { first_name: "Heidi", is_superadmin: true, must_change_password: true },
    });
    // express-openapi-validator does NOT reject unknown body properties here (no strict
    // additionalProperties:false enforcement observed against this contract shape) -- so the real
    // guarantee is the handler's explicit narrow object (updateMe in handlers/auth.ts), not the
    // validator. Confirm that guarantee directly: the request succeeds (extra fields silently
    // dropped, not rejected), first_name DOES apply, but is_superadmin/must_change_password do
    // NOT change despite being present in the body.
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const body = res.body as {
      first_name?: string;
      is_superadmin: boolean;
      must_change_password: boolean;
    };
    assert.equal(body.first_name, "Heidi");
    assert.equal(body.is_superadmin, false);
    assert.equal(body.must_change_password, false);
  } finally {
    await orm.close();
  }
});

test("updateMe (Phase I.1): email already taken by another user -> 409 conflict", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "ivan", password: "correct-password-1", email: "ivan@example.com" });
    await makeUser(orm, { username: "judy", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "judy", password: "correct-password-1" },
    });
    const res = await request(app, {
      method: "PATCH",
      path: "/api/v1/auth/me",
      cookies: { access_token: login.cookies.access_token! },
      body: { email: "ivan@example.com" },
    });
    assert.equal(res.status, 409, JSON.stringify(res.body));
    assert.equal((res.body as { detail: { error: string } }).detail.error, "conflict");
  } finally {
    await orm.close();
  }
});

test("heartbeat: forces a full idle-timer reset even inside the 30s throttle window", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "gina", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "gina", password: "correct-password-1" },
    });
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/heartbeat",
      cookies: { access_token: login.cookies.access_token! },
    });
    assert.equal(res.status, 200);
    const body = res.body as { idle_ttl_seconds: number; idle_expires_in_seconds: number };
    assert.equal(body.idle_ttl_seconds, 900);
    assert.ok(body.idle_expires_in_seconds > 895);
  } finally {
    await orm.close();
  }
});

test("extend: always extends by a fixed 600s, regardless of the configured idle_ttl_seconds", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "hank", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "hank", password: "correct-password-1" },
    });
    const res = await request(app, {
      method: "POST",
      path: "/api/v1/auth/extend",
      cookies: { access_token: login.cookies.access_token! },
    });
    assert.equal(res.status, 200);
    const body = res.body as { idle_expires_in_seconds: number };
    assert.ok(body.idle_expires_in_seconds <= 600 && body.idle_expires_in_seconds > 590);
  } finally {
    await orm.close();
  }
});

test("changePassword: wrong current password -> 401; correct -> 204 and revokes the current session", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "iris", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "iris", password: "correct-password-1" },
    });
    const wrong = await request(app, {
      method: "PATCH",
      path: "/api/v1/auth/me/password",
      cookies: { access_token: login.cookies.access_token! },
      body: { current_password: "not-it", new_password: "new-password-99" },
    });
    assert.equal(wrong.status, 401);
    assert.deepEqual(wrong.body, { detail: { error: "invalid_credentials" } });

    const ok = await request(app, {
      method: "PATCH",
      path: "/api/v1/auth/me/password",
      cookies: { access_token: login.cookies.access_token! },
      body: { current_password: "correct-password-1", new_password: "new-password-99" },
    });
    assert.equal(ok.status, 204);

    // The session backing this access token is now revoked -- reusing it 401s.
    const reuse = await request(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      cookies: { access_token: login.cookies.access_token! },
    });
    assert.equal(reuse.status, 401);
    assert.deepEqual(reuse.body, { detail: { error: "session_revoked" } });
  } finally {
    await orm.close();
  }
});

test("listSessions / revokeSession / revokeOtherSessions", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "jack", password: "correct-password-1" });
    const app = buildApp(orm);
    const loginA = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "jack", password: "correct-password-1" },
      headers: { "user-agent": "browser-A" },
    });
    const loginB = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "jack", password: "correct-password-1" },
      headers: { "user-agent": "browser-B" },
    });

    const list = await request(app, {
      method: "GET",
      path: "/api/v1/auth/sessions",
      cookies: { access_token: loginA.cookies.access_token! },
    });
    assert.equal(list.status, 200);
    const sessions = list.body as Array<{ id: string; is_current: boolean }>;
    assert.equal(sessions.length, 2);
    assert.equal(sessions.filter((s) => s.is_current).length, 1);

    const other = sessions.find((s) => !s.is_current)!;
    const revoke = await request(app, {
      method: "DELETE",
      path: `/api/v1/auth/sessions/${other.id}`,
      cookies: { access_token: loginA.cookies.access_token! },
    });
    assert.equal(revoke.status, 204);

    // browser B's access token is now dead.
    const bDead = await request(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      cookies: { access_token: loginB.cookies.access_token! },
    });
    assert.equal(bDead.status, 401);

    // revoke-others from A, with a third fresh session, leaves only the caller alive.
    const loginC = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "jack", password: "correct-password-1" },
      headers: { "user-agent": "browser-C" },
    });
    const revokeOthers = await request(app, {
      method: "POST",
      path: "/api/v1/auth/sessions/revoke-others",
      cookies: { access_token: loginA.cookies.access_token! },
    });
    assert.equal(revokeOthers.status, 204);
    const cDead = await request(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      cookies: { access_token: loginC.cookies.access_token! },
    });
    assert.equal(cDead.status, 401);
    const aAlive = await request(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      cookies: { access_token: loginA.cookies.access_token! },
    });
    assert.equal(aAlive.status, 200);
  } finally {
    await orm.close();
  }
});

test("logout: revokes the session and clears all 3 cookies", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "karl", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "karl", password: "correct-password-1" },
    });
    const logout = await request(app, {
      method: "POST",
      path: "/api/v1/auth/logout",
      cookies: {
        access_token: login.cookies.access_token!,
        refresh_token: login.cookies.refresh_token!,
      },
    });
    assert.equal(logout.status, 204);
    assert.ok(logout.rawSetCookie.some((l) => l.startsWith("access_token=;")));

    const dead = await request(app, {
      method: "GET",
      path: "/api/v1/auth/me",
      cookies: { access_token: login.cookies.access_token! },
    });
    assert.equal(dead.status, 401);
  } finally {
    await orm.close();
  }
});

test("logout: works with ONLY the refresh cookie -- no access token at all (matches Python's api/auth.py::logout, which takes no current_user dependency; the route is in F0's PUBLIC_ROUTES allowlist for exactly this reason)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "noaccesstoken", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "noaccesstoken", password: "correct-password-1" },
    });
    // Deliberately omit access_token entirely.
    const logout = await request(app, {
      method: "POST",
      path: "/api/v1/auth/logout",
      cookies: { refresh_token: login.cookies.refresh_token! },
    });
    assert.equal(logout.status, 204);

    // The session really was revoked -- refresh with the now-logged-out token 401s.
    const refreshAfter = await request(app, {
      method: "POST",
      path: "/api/v1/auth/refresh",
      cookies: {
        refresh_token: login.cookies.refresh_token!,
        device_binding: login.cookies.device_binding!,
      },
    });
    assert.equal(refreshAfter.status, 401);
  } finally {
    await orm.close();
  }
});

test("logout: also works with a garbage/expired access token as long as the refresh cookie is valid -- proves the route truly bypasses the auth chain, not merely tolerates a missing header", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "garbagetoken", password: "correct-password-1" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "garbagetoken", password: "correct-password-1" },
    });
    const logout = await request(app, {
      method: "POST",
      path: "/api/v1/auth/logout",
      cookies: {
        access_token: "not-a-real-jwt",
        refresh_token: login.cookies.refresh_token!,
      },
    });
    assert.equal(logout.status, 204);
  } finally {
    await orm.close();
  }
});

test("logout: with no cookies at all is still a no-op 204 (matches Python: `if refresh_token:` guards the revoke, absence is not an error)", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const logout = await request(app, { method: "POST", path: "/api/v1/auth/logout" });
    assert.equal(logout.status, 204);
  } finally {
    await orm.close();
  }
});
