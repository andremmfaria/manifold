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
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    await makeUser(orm, { username: "reg", password: "reg-password-1" });
    const app = buildApp(orm);

    const rootCookies = await login(app, "root", "root-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/admin/jobs",
      cookies: rootCookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as {
      jobs: {
        name: string;
        cron: string;
        last_run_at?: string;
        last_status?: string;
        last_error?: string;
      }[];
    };
    assert.deepEqual(
      body.jobs.map((j) => j.name),
      [
        "sync_all_connections",
        "evaluate_all_alarms",
        "detect_recurrence",
        "run_data_retention_jobs",
      ],
    );
    // Phase I.9: no JobRunStatus rows exist yet in this fresh test DB -- every job's last-run
    // fields must be absent, not some fabricated placeholder.
    for (const job of body.jobs) {
      assert.equal(job.last_run_at, undefined);
      assert.equal(job.last_status, undefined);
      assert.equal(job.last_error, undefined);
    }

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
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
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

test("triggerSyncAllConnections/triggerRunDataRetentionJobs (Phase I.9): 202 accepted and enqueued", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    const jobsClient = new NoopJobsClient();
    const app = buildApp(orm, { jobsClient });
    const cookies = await login(app, "root", "root-password-1");

    const sync = await request(app, {
      method: "POST",
      path: "/api/v1/admin/jobs/sync-all-connections/trigger",
      cookies,
    });
    assert.equal(sync.status, 202);
    assert.deepEqual(sync.body, { status: "queued" });
    assert.equal(jobsClient.syncAllConnectionsCalls.length, 1);

    const retention = await request(app, {
      method: "POST",
      path: "/api/v1/admin/jobs/run-data-retention/trigger",
      cookies,
    });
    assert.equal(retention.status, 202);
    assert.deepEqual(retention.body, { status: "queued" });
    assert.equal(jobsClient.runDataRetentionJobsCalls.length, 1);
  } finally {
    await orm.close();
  }
});

test("listAdminJobs (Phase I.9): reflects JobRunStatus rows written by the worker", async () => {
  const orm = await makeOrm();
  try {
    await makeUser(orm, { username: "root", password: "root-password-1", isSuperadmin: true });
    const { recordJobRun } = await import("../../src/jobs/run-status.js");
    await recordJobRun(orm, "detect_recurrence", "success");
    await recordJobRun(orm, "run_data_retention_jobs", "failure", "boom");

    const app = buildApp(orm);
    const cookies = await login(app, "root", "root-password-1");
    const res = await request(app, {
      method: "GET",
      path: "/api/v1/admin/jobs",
      cookies,
    });
    assert.equal(res.status, 200);
    const body = res.body as {
      jobs: { name: string; last_run_at?: string; last_status?: string; last_error?: string }[];
    };
    const byName = Object.fromEntries(body.jobs.map((j) => [j.name, j]));
    assert.equal(byName.detect_recurrence.last_status, "success");
    assert.ok(byName.detect_recurrence.last_run_at);
    assert.equal(byName.detect_recurrence.last_error, undefined);
    assert.equal(byName.run_data_retention_jobs.last_status, "failure");
    assert.equal(byName.run_data_retention_jobs.last_error, "boom");
    // Jobs never run must still have no last-run fields.
    assert.equal(byName.sync_all_connections.last_run_at, undefined);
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
