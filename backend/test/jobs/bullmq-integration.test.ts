import assert from "node:assert/strict";
import test from "node:test";

import { Queue, Worker } from "bullmq";

import { BullMqJobsClient } from "../../src/jobs/client.js";
import { CRON_JOB_NAMES, ON_DEMAND_JOB_NAMES, QUEUE_NAME } from "../../src/jobs/job-names.js";
import { parseRedisUrl } from "../../src/jobs/redis-connection.js";
import { createQueue, upsertJobSchedulers } from "../../src/jobs/queue.js";

const REDIS_URL = process.env.TEST_REDIS_URL ?? "redis://127.0.0.1:16379";

function uniqueQueueSuffix(): string {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

test("job-names: exactly 4 cron jobs and 3 on-demand jobs are declared", () => {
  assert.equal(CRON_JOB_NAMES.length, 4);
  assert.equal(ON_DEMAND_JOB_NAMES.length, 3);
  assert.deepEqual(
    [...CRON_JOB_NAMES],
    ["sync_all_connections", "evaluate_all_alarms", "detect_recurrence", "run_data_retention_jobs"],
  );
  assert.deepEqual(
    [...ON_DEMAND_JOB_NAMES],
    ["sync_connection", "dispatch_alarm_notifications", "dispatch_system_notification"],
  );
});

test("upsertJobSchedulers: registers exactly the 4 cron jobs with their configured patterns, idempotently", async () => {
  const connection = parseRedisUrl(REDIS_URL);
  const suffix = uniqueQueueSuffix();
  const queue = new Queue(`${QUEUE_NAME}-test-${suffix}`, { connection });
  try {
    const schedules = {
      syncCron: "*/5 * * * *",
      alarmEvalCron: "*/5 * * * *",
      recurrenceDetectCron: "0 3 * * *",
      cleanupCron: "0 4 * * *",
    };
    await upsertJobSchedulers(queue, schedules);
    // Calling it again must not create duplicates (upsert, not insert).
    await upsertJobSchedulers(queue, schedules);

    const schedulers = await queue.getJobSchedulers();
    assert.equal(schedulers.length, 4, "exactly 4 cron job schedulers registered, no duplicates");
    const names = schedulers.map((s) => s.name).sort();
    assert.deepEqual(names, [...CRON_JOB_NAMES].sort());

    const syncScheduler = schedulers.find((s) => s.name === "sync_all_connections");
    assert.equal(syncScheduler?.pattern, "*/5 * * * *");
    const cleanupScheduler = schedulers.find((s) => s.name === "run_data_retention_jobs");
    assert.equal(cleanupScheduler?.pattern, "0 4 * * *");
  } finally {
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

test("BullMqJobsClient: dispatch_alarm_notifications/dispatch_system_notification are enqueued with attempts:1", async () => {
  const connection = parseRedisUrl(REDIS_URL);
  const suffix = uniqueQueueSuffix();
  const queue = new Queue(`${QUEUE_NAME}-test-${suffix}`, { connection });
  try {
    const client = new BullMqJobsClient(queue);
    await client.dispatchAlarmNotifications({ alarmFiringEventId: "evt-1" });
    await client.dispatchSystemNotification({
      notificationType: "system_event",
      notifierIds: ["n1"],
      ownerUserId: "u1",
      payloadDict: {},
    });
    await client.enqueueSyncConnection({ connectionId: "conn-1" });

    const waiting = await queue.getJobs(["waiting", "delayed"]);
    const byName = new Map(waiting.map((j) => [j.name, j]));

    assert.equal(byName.get("dispatch_alarm_notifications")?.opts.attempts, 1);
    assert.equal(byName.get("dispatch_system_notification")?.opts.attempts, 1);
    // sync_connection is NOT forced to attempts:1 -- only the two dispatch jobs are (C-7).
    assert.notEqual(byName.get("sync_connection")?.opts.attempts, 1);
  } finally {
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

test("a job enqueued with attempts:1 is marked failed after exactly ONE attempt when its processor always throws", async () => {
  const connection = parseRedisUrl(REDIS_URL);
  const suffix = uniqueQueueSuffix();
  const queueName = `${QUEUE_NAME}-test-${suffix}`;
  const queue = new Queue(queueName, { connection });
  let attempts = 0;
  const worker = new Worker(
    queueName,
    async () => {
      attempts += 1;
      throw new Error("forced failure");
    },
    { connection },
  );

  try {
    const failedPromise = new Promise<void>((resolve) => {
      worker.on("failed", () => resolve());
    });
    await queue.add(
      "dispatch_alarm_notifications",
      { alarmFiringEventId: "evt-2" },
      { attempts: 1 },
    );
    await failedPromise;

    // Give BullMQ a moment in case it were (incorrectly) about to retry.
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(attempts, 1, "BullMQ must not add its own retries on top of attempts:1");
  } finally {
    await worker.close();
    await queue.obliterate({ force: true });
    await queue.close();
  }
});

test("isCronJobName (Phase I.9): classifies exactly the 4 cron job names, not the 3 on-demand ones", async () => {
  const { isCronJobName } = await import("../../src/jobs/worker.js");
  for (const name of CRON_JOB_NAMES) {
    assert.equal(isCronJobName(name), true, `${name} should be a cron job name`);
  }
  for (const name of ON_DEMAND_JOB_NAMES) {
    assert.equal(isCronJobName(name), false, `${name} should NOT be a cron job name`);
  }
  assert.equal(isCronJobName("totally-unknown-job"), false);
});
