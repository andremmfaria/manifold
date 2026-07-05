import assert from "node:assert/strict";
import test from "node:test";

import { makeOrm, makeUser, buildApp, request } from "./test-helpers.js";

test("getSettings: any authenticated user can read (NOT superadmin-gated, per settings.py)", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "reg", password: "reg-password-1", role: "regular" });
    const app = buildApp(orm);
    const login = await request(app, {
      method: "POST",
      path: "/api/v1/auth/login",
      body: { username: "reg", password: "reg-password-1" },
    });
    assert.equal(login.status, 200);

    const res = await request(app, {
      method: "GET",
      path: "/api/v1/settings",
      cookies: login.cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as {
      app_env: string;
      sync_cron: string;
      alarm_eval_cron: string;
      recurrence_detect_cron: string;
      cleanup_cron: string;
      log_level: string;
      access_token_expire_minutes: number;
      refresh_token_expire_days: number;
    };
    assert.equal(body.sync_cron, "*/5 * * * *");
    assert.equal(body.alarm_eval_cron, "*/5 * * * *");
    assert.equal(body.recurrence_detect_cron, "0 3 * * *");
    assert.equal(body.cleanup_cron, "0 4 * * *");
    assert.equal(body.access_token_expire_minutes, 15);
    assert.equal(body.refresh_token_expire_days, 7);
  } finally {
    await orm.close();
  }
});

test("getSettings: unauthenticated request is 401", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, { method: "GET", path: "/api/v1/settings" });
    assert.equal(res.status, 401);
  } finally {
    await orm.close();
  }
});
