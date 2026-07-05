import { Worker } from "bullmq";
import type { Job } from "bullmq";

import { CRON_JOB_NAMES, QUEUE_NAME } from "./job-names.js";
import type { CronJobName } from "./job-names.js";
import * as processors from "./processors.js";
import type { JobProcessorContext } from "./processors.js";
import type { RedisConnectionOptions } from "./redis-connection.js";
import type { RetentionOptions } from "./retention.js";
import { recordJobRun } from "./run-status.js";

export interface WorkerDependencies {
  ctx: JobProcessorContext;
  connection: RedisConnectionOptions;
  retentionOptions: RetentionOptions;
}

/** Exported for direct unit testing (Phase I.9) -- a full live-BullMQ-Worker test would need real
 *  DEK/EntityManager context for every processor body just to exercise this one classification
 *  branch, which is already covered end-to-end by `recordJobRun`'s own direct test
 *  (test/handlers/admin.test.ts). This function is the one genuinely new decision point in
 *  `createWorker`'s job-dispatch wrapper, so it gets its own focused test instead. */
export function isCronJobName(name: string): name is CronJobName {
  return (CRON_JOB_NAMES as readonly string[]).includes(name);
}

/**
 * Single BullMQ `Worker` dispatching every one of the 7 registered job names (plan §8 Phase F2
 * task 4) to its processor body (`processors.ts`). Mirrors Taskiq's single-process-handles-
 * every-`@broker.task` model -- Python doesn't split workers per queue label either (the `queue`
 * labels on `@broker.task` are informational/routing hints, not separate consumer processes).
 *
 * Phase I.9 (plan §9 item 9): after each of the 4 CRON job names' processor body settles (success
 * or throw), records the outcome via `recordJobRun` -- backs `GET /admin/jobs`'s last-run
 * timestamp/status. Deliberately scoped to only the 4 CRON_JOB_NAMES, not the 3 on-demand job
 * types, which have no single "last run" concept (see `entities/job-run-status.ts`). The re-throw
 * after recording a failure is required -- BullMQ's own retry/failed-event bookkeeping depends on
 * the job promise actually rejecting, so recording must not swallow the error.
 */
export function createWorker(deps: WorkerDependencies): Worker {
  const { ctx, connection, retentionOptions } = deps;

  return new Worker(
    QUEUE_NAME,
    async (job: Job) => {
      const cronName = isCronJobName(job.name) ? job.name : null;
      try {
        const result = await (async () => {
          switch (job.name) {
            case "sync_all_connections":
              return processors.syncAllConnections(ctx);
            case "sync_connection":
              return processors.syncConnection(ctx, job.data);
            case "evaluate_all_alarms":
              return processors.evaluateAllAlarms(ctx);
            case "detect_recurrence":
              return processors.detectRecurrence(ctx);
            case "run_data_retention_jobs":
              return processors.runDataRetention(ctx, retentionOptions);
            case "dispatch_alarm_notifications":
              return processors.dispatchAlarmNotifications(ctx, job.data);
            case "dispatch_system_notification":
              return processors.dispatchSystemNotification(ctx, job.data);
            default:
              throw new Error(`unknown job name: ${job.name}`);
          }
        })();
        if (cronName !== null) {
          await recordJobRun(ctx.orm, cronName, "success");
        }
        return result;
      } catch (err) {
        if (cronName !== null) {
          const message = err instanceof Error ? err.message : String(err);
          await recordJobRun(ctx.orm, cronName, "failure", message);
        }
        throw err;
      }
    },
    { connection },
  );
}
