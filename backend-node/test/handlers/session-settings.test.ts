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
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    await makeUser(orm, { username: "reg", password: "reg-password-1", role: "regular" });
    const app = buildApp(orm);

    const rootCookies = await login(app, "root", "root-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/session-settings",
      cookies: rootCookies,
    });
    assert.equal(res.status, 200);
    assert.equal((res.body as { idle_ttl_seconds: number }).idle_ttl_seconds, 900);
    assert.equal((res.body as { updated_at?: string }).updated_at, undefined);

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
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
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
