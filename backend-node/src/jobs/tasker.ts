#!/usr/bin/env node
/**
 * `manifold-tasker` -- the single scheduler/worker process (plan §8 Phase F2 task 4: "single
 * scheduler process"). Registers the 4 cron job schedulers (idempotent -- safe to run this
 * entrypoint on every deploy) and starts the one BullMQ `Worker` that processes all 7 job types.
 * Must be run as exactly one process per deployment for the scheduler-registration half (running
 * it N times just means N idempotent re-registrations of the same 4 schedules, but N workers all
 * competing for jobs off the same queue is the intended, safe scaling story for the WORKER half --
 * BullMQ workers are safe to run in parallel; only `upsertJobScheduler` registration benefits from
 * being deliberate about which process calls it, per the plan's own phrasing).
 */
import "reflect-metadata";

import { createRedisConnection, parseRedisUrl } from "./redis-connection.js";
import { jobsConfigFromEnv } from "./config.js";
import { createQueue, upsertJobSchedulers } from "./queue.js";
import { createWorker } from "./worker.js";
import { RedisSyncLock } from "./lock.js";
import { createOrmFromEnv } from "../startup/db.js";
import type { JobProcessorContext } from "./processors.js";

async function main(): Promise<void> {
  const config = jobsConfigFromEnv();
  const databaseUrl = process.env.DATABASE_URL ?? "sqlite+aiosqlite:///data/manifold.db";

  const orm = await createOrmFromEnv(databaseUrl);
  const connectionOptions = parseRedisUrl(config.redisUrl);
  const lockClient = createRedisConnection(config.redisUrl);
  const syncLock = new RedisSyncLock(lockClient);

  const ctx: JobProcessorContext = {
    orm,
    secretKey: config.secretKey,
    systemNotifierId: config.systemNotifierId,
    // The tasker process's own `JobsClient` (used only by the alarm evaluator, running inside
    // this same process) IS the real BullMQ client -- constructed below, after `queue` exists.
    jobsClient: undefined as never,
    syncLock,
  };

  const queue = createQueue(connectionOptions);
  await upsertJobSchedulers(queue, {
    syncCron: config.syncCron,
    alarmEvalCron: config.alarmEvalCron,
    recurrenceDetectCron: config.recurrenceDetectCron,
    cleanupCron: config.cleanupCron,
  });

  const { BullMqJobsClient } = await import("./client.js");
  ctx.jobsClient = new BullMqJobsClient(queue);

  const worker = createWorker({
    ctx,
    connection: connectionOptions,
    retentionOptions: {
      syncRunRetentionDays: config.syncRunRetentionDays,
      notificationDeliveryRetentionDays: config.notificationDeliveryRetentionDays,
      alarmEvaluationRetentionDays: config.alarmEvaluationRetentionDays,
      eventRetentionDays: config.eventRetentionDays,
    },
  });

  worker.on("failed", (job, err) => {
    // eslint-disable-next-line no-console
    console.error(`job ${job?.name ?? "unknown"} (${job?.id ?? "?"}) failed:`, err);
  });

  const shutdown = async () => {
    await worker.close();
    await queue.close();
    lockClient.disconnect();
    await orm.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  // eslint-disable-next-line no-console
  console.log("manifold-tasker: worker running, cron schedulers registered");
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error("manifold-tasker failed to start:", err);
  process.exit(1);
});
