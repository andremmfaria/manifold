import { Queue } from "bullmq";

import { CRON_JOB_NAMES, QUEUE_NAME } from "./job-names.js";
import type { RedisConnectionOptions } from "./redis-connection.js";

export function createQueue(connection: RedisConnectionOptions): Queue {
  return new Queue(QUEUE_NAME, { connection });
}

export interface CronSchedules {
  syncCron: string;
  alarmEvalCron: string;
  recurrenceDetectCron: string;
  cleanupCron: string;
}

/**
 * Registers the 4 cron jobs via BullMQ v5's `upsertJobScheduler` API (the v5 replacement for the
 * old `repeat` job option) -- idempotent by design (`upsertJobScheduler` keyed by `schedulerId`),
 * so calling this on every `manifold-tasker` boot is safe and never creates duplicate repeatable
 * jobs. Per the plan: this MUST only run from the single scheduler process, never from an
 * HTTP-handler process, to avoid every app instance registering its own copy of the same 4
 * schedules.
 */
export async function upsertJobSchedulers(queue: Queue, schedules: CronSchedules): Promise<void> {
  await queue.upsertJobScheduler(
    CRON_JOB_NAMES[0],
    { pattern: schedules.syncCron },
    { name: CRON_JOB_NAMES[0], data: {} },
  );
  await queue.upsertJobScheduler(
    CRON_JOB_NAMES[1],
    { pattern: schedules.alarmEvalCron },
    { name: CRON_JOB_NAMES[1], data: {} },
  );
  await queue.upsertJobScheduler(
    CRON_JOB_NAMES[2],
    { pattern: schedules.recurrenceDetectCron },
    { name: CRON_JOB_NAMES[2], data: {} },
  );
  await queue.upsertJobScheduler(
    CRON_JOB_NAMES[3],
    { pattern: schedules.cleanupCron },
    { name: CRON_JOB_NAMES[3], data: {} },
  );
}
