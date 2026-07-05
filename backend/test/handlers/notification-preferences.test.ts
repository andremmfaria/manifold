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

test("getNotificationPreferences: no row yet -> config defaults, no updated_at", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "olga", password: "olga-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "olga", "olga-password-1");

    const res = await request(app, {
      method: "GET",
      path: "/api/v1/users/me/notification-preferences",
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as {
      alarm_fires: boolean;
      large_transaction: boolean;
      sync_failures: boolean;
      weekly_summary: boolean;
      security_alerts: boolean;
      updated_at?: string;
    };
    assert.equal(body.alarm_fires, true);
    assert.equal(body.large_transaction, true);
    assert.equal(body.sync_failures, true);
    assert.equal(body.weekly_summary, false);
    assert.equal(body.security_alerts, true);
    assert.equal(body.updated_at, undefined);
  } finally {
    await orm.close();
  }
});

test("updateNotificationPreferences: creates the row, partial patch preserves other toggles", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "peter", password: "peter-password-1" });
    const app = buildApp(orm);
    const cookies = await login(app, "peter", "peter-password-1");

    const first = await request(app, {
      method: "PATCH",
      path: "/api/v1/users/me/notification-preferences",
      cookies,
      body: { weekly_summary: true, security_alerts: false },
    });
    assert.equal(first.status, 200, JSON.stringify(first.body));
    const firstBody = first.body as {
      alarm_fires: boolean;
      weekly_summary: boolean;
      security_alerts: boolean;
      updated_at?: string;
    };
    assert.equal(firstBody.weekly_summary, true);
    assert.equal(firstBody.security_alerts, false);
    assert.equal(firstBody.alarm_fires, true); // untouched, default preserved
    assert.ok(firstBody.updated_at);

    const second = await request(app, {
      method: "PATCH",
      path: "/api/v1/users/me/notification-preferences",
      cookies,
      body: { alarm_fires: false },
    });
    assert.equal(second.status, 200);
    const secondBody = second.body as {
      alarm_fires: boolean;
      weekly_summary: boolean;
      security_alerts: boolean;
    };
    assert.equal(secondBody.alarm_fires, false);
    // Prior partial-patch values from the first request must survive untouched.
    assert.equal(secondBody.weekly_summary, true);
    assert.equal(secondBody.security_alerts, false);
  } finally {
    await orm.close();
  }
});
