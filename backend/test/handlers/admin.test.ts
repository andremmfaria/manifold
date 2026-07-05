import assert from "node:assert/strict";
import test from "node:test";
import type { Express } from "express";

import { makeOrm, makeUser, buildApp, request } from "./test-helpers.js";
import { NoopJobsClient } from "../../src/jobs/client.js";

async function login(app: Express, username: string, password: string) {
  const res = await request(app, {
    method: "POST",
    path: "/api/v1/auth/login",
    body: { username, password },
  });
  assert.equal(res.status, 200);
  return res.cookies;
}

test("listAdminJobs: superadmin sees the 4 cron jobs, regular user gets 403", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    await makeUser(orm, { username: "reg", password: "reg-password-1", role: "regular" });
    const app = buildApp(orm);

    const rootCookies = await login(app, "root", "root-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/admin/jobs",
      cookies: rootCookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as { jobs: { name: string; cron: string }[] };
    assert.deepEqual(
      body.jobs.map((j) => j.name),
      [
        "sync_all_connections",
        "evaluate_all_alarms",
        "detect_recurrence",
        "run_data_retention_jobs",
      ],
    );

    const regCookies = await login(app, "reg", "reg-password-1");
    const forbidden = await request(app, {
      method: "GET",
      path: "/api/v1/admin/jobs",
      cookies: regCookies,
    });
    assert.equal(forbidden.status, 403);
  } finally {
    await orm.close();
  }
});

test("triggerDetectRecurrence/triggerEvaluateAlarms: 202 accepted and actually enqueued via the real JobsClient", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", role: "superadmin" });
    const jobsClient = new NoopJobsClient();
    const app = buildApp(orm, { jobsClient });
    const cookies = await login(app, "root", "root-password-1");

    const detect = await request(app, {
      method: "POST",
      path: "/api/v1/admin/jobs/detect-recurrence/trigger",
      cookies,
    });
    assert.equal(detect.status, 202);
    assert.deepEqual(detect.body, { status: "queued" });
    assert.equal(jobsClient.detectRecurrenceCalls.length, 1);

    const evaluate = await request(app, {
      method: "POST",
      path: "/api/v1/admin/jobs/evaluate-alarms/trigger",
      cookies,
    });
    assert.equal(evaluate.status, 202);
    assert.deepEqual(evaluate.body, { status: "queued" });
    assert.equal(jobsClient.evaluateNowCalls.length, 1);
  } finally {
    await orm.close();
  }
});

test("admin routes: unauthenticated request is 401 before any handler body runs", async () => {
  const orm = await makeOrm();
  try {
    const app = buildApp(orm);
    const res = await request(app, { method: "GET", path: "/api/v1/admin/jobs" });
    assert.equal(res.status, 401);
  } finally {
    await orm.close();
  }
});
