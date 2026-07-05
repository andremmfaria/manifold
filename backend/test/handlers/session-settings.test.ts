import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { makeOrm, makeUser, buildApp, request } from "./test-helpers.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

test("getSessionSettings: no row yet -> config default (900), superadmin-gated", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    await makeUser(orm, { username: "reg", password: "reg-password-1" });
    const app = buildApp(orm);

    const rootCookies = await login(app, "root", "root-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/session-settings",
      cookies: rootCookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as {
      idle_ttl_seconds: number;
      password_min_length: number;
      password_require_uppercase: boolean;
      password_require_number: boolean;
      lockout_threshold: number;
      lockout_duration_minutes: number;
      updated_at?: string;
    };
    assert.equal(body.idle_ttl_seconds, 900);
    // Phase I.8 defaults, no row yet.
    assert.equal(body.password_min_length, 8);
    assert.equal(body.password_require_uppercase, false);
    assert.equal(body.password_require_number, false);
    assert.equal(body.lockout_threshold, 0);
    assert.equal(body.lockout_duration_minutes, 15);
    assert.equal(body.updated_at, undefined);

    const regCookies = await login(app, "reg", "reg-password-1");
    const forbidden = await request(app, {
      method: "GET",
      path: "/api/v1/session-settings",
      cookies: regCookies,
    });
    assert.equal(forbidden.status, 403);
  } finally {
    await orm.close();
  }
});

test("updateSessionSettings: upserts the row and getSessionSettings reflects it afterwards", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const updated = await request(app, {
      method: "PUT",
      path: "/api/v1/session-settings",
      cookies,
      body: { idle_ttl_seconds: 1800 },
    });
    assert.equal(updated.status, 200);
    const updatedBody = updated.body as { idle_ttl_seconds: number; updated_at?: string };
    assert.equal(updatedBody.idle_ttl_seconds, 1800);
    assert.ok(updatedBody.updated_at);

    const fetched = await request(app, {
      method: "GET",
      path: "/api/v1/session-settings",
      cookies,
    });
    assert.equal(fetched.status, 200);
    assert.equal((fetched.body as { idle_ttl_seconds: number }).idle_ttl_seconds, 1800);
  } finally {
    await orm.close();
  }
});

test("updateSessionSettings (Phase I.8): password-policy fields are optional, upsert independently of idle_ttl_seconds", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    // Only idle_ttl_seconds sent -- password-policy fields must fall back to their defaults,
    // not be rejected as missing (they're optional on this PUT, unlike idle_ttl_seconds).
    const first = await request(app, {
      method: "PUT",
      path: "/api/v1/session-settings",
      cookies,
      body: { idle_ttl_seconds: 1200 },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const firstBody = first.body as { password_min_length: number; lockout_threshold: number };
    assert.equal(firstBody.password_min_length, 8);
    assert.equal(firstBody.lockout_threshold, 0);

    // Now set password-policy fields explicitly -- idle_ttl_seconds must survive untouched
    // (it's still required on this PUT and always resent, but only its OWN value should apply).
    const second = await request(app, {
      method: "PUT",
      path: "/api/v1/session-settings",
      cookies,
      body: {
        idle_ttl_seconds: 1200,
        password_min_length: 12,
        password_require_uppercase: true,
        lockout_threshold: 5,
        lockout_duration_minutes: 30,
      },
    });
    assert.equal(second.status, 200, JSON.stringify(second.body));
    const secondBody = second.body as {
      idle_ttl_seconds: number;
      password_min_length: number;
      password_require_uppercase: boolean;
      password_require_number: boolean;
      lockout_threshold: number;
      lockout_duration_minutes: number;
    };
    assert.equal(secondBody.idle_ttl_seconds, 1200);
    assert.equal(secondBody.password_min_length, 12);
    assert.equal(secondBody.password_require_uppercase, true);
    assert.equal(secondBody.password_require_number, false); // untouched
    assert.equal(secondBody.lockout_threshold, 5);
    assert.equal(secondBody.lockout_duration_minutes, 30);
  } finally {
    await orm.close();
  }
});
