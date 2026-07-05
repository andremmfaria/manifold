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

test("getInstanceSettings: no row yet -> config defaults, superadmin-gated", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    await makeUser(orm, { username: "reg", password: "reg-password-1" });
    const app = buildApp(orm);

    const rootCookies = await login(app, "root", "root-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/admin/instance",
      cookies: rootCookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as {
      name: string;
      timezone: string;
      retention_days: number;
      updated_at?: string;
    };
    assert.equal(body.name, "Manifold");
    assert.equal(body.timezone, "UTC");
    assert.equal(body.retention_days, 90);
    assert.equal(body.updated_at, undefined);

    const regCookies = await login(app, "reg", "reg-password-1");
    const forbidden = await request(app, {
      method: "GET",
      path: "/api/v1/admin/instance",
      cookies: regCookies,
    });
    assert.equal(forbidden.status, 403);
  } finally {
    await orm.close();
  }
});

test("updateInstanceSettings: upserts the row, partial patch preserves other fields", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");

    const first = await request(app, {
      method: "PATCH",
      path: "/api/v1/admin/instance",
      cookies,
      body: { name: "Acme Manifold", timezone: "Europe/London" },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const firstBody = first.body as { name: string; timezone: string; retention_days: number };
    assert.equal(firstBody.name, "Acme Manifold");
    assert.equal(firstBody.timezone, "Europe/London");
    assert.equal(firstBody.retention_days, 90); // untouched default

    const second = await request(app, {
      method: "PATCH",
      path: "/api/v1/admin/instance",
      cookies,
      body: { retention_days: 30 },
    });
    assert.equal(second.status, 200);
    const secondBody = second.body as { name: string; timezone: string; retention_days: number };
    assert.equal(secondBody.retention_days, 30);
    assert.equal(secondBody.name, "Acme Manifold"); // survives from the first patch
    assert.equal(secondBody.timezone, "Europe/London");
  } finally {
    await orm.close();
  }
});
